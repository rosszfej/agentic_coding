import type { Options, query as sdkQuery, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Report, RunRequest, RunResult } from "@ac2/shared";
import type { Emit } from "./emit.js";
import type { Git } from "./git.js";
import { buildPrompt, buildReportRetryPrompt } from "./prompt.js";
import { RUN_MARKER, stopRunProcesses, type LeftoverProcess } from "./processes.js";
import { extractReport, failedReport } from "./report.js";
import { createToolGuard } from "./toolGuard.js";
import { WritePolicyChecker } from "./writePolicy.js";

export interface RunnerDeps {
  query: typeof sdkQuery;
  git: Git;
  emit: Emit;
  /** Aborted on SIGTERM (user Stop / server timeout). */
  signal: AbortSignal;
  env?: Record<string, string | undefined>;
  /** Stops processes the run left running; defaults to the /proc-based implementation. */
  stopLeftovers?: (runId: string) => Promise<LeftoverProcess[]>;
}

interface TurnOutcome {
  sessionId: string | null;
  finalText: string | null;
  error: string | null;
}

/**
 * One sub-agent run (SPEC §4.3 steps 4–7):
 * query → report extraction (+1 retry) → post-run write-policy verification → commit.
 * Never throws: every failure becomes a `failed` report so the server always gets a result.
 */
export async function executeRun(req: RunRequest, deps: RunnerDeps): Promise<RunResult> {
  const { emit, git, signal } = deps;
  const policy = new WritePolicyChecker(req.writePolicy, req.cwd);
  const abortController = new AbortController();
  signal.addEventListener("abort", () => abortController.abort(), { once: true });

  emit("runner.started", { agent: req.agent, kind: req.kind, model: req.model });

  const tools = req.librarySkills.length && !req.allowedTools.includes("Skill") ? [...req.allowedTools, "Skill"] : req.allowedTools;
  const baseOptions: Options = {
    cwd: req.cwd,
    model: req.model,
    systemPrompt: { type: "preset", preset: "claude_code", append: req.roleSkill.body },
    settingSources: ["project"],
    skills: req.librarySkills,
    // Skill must be available for the attached library skills to be loadable at all.
    tools: tools,
    allowedTools: tools,
    // Not "dontAsk": Claude Code still asks about some Bash commands even when Bash is allowed
    // (e.g. a server sent to the background), and dontAsk turns that into a denial the agent
    // cannot get past. Instead nothing prompts: canUseTool approves exactly the agent's tools.
    // The PreToolUse hook runs first and its deny always wins (write policy, Bash deny list).
    permissionMode: "default",
    canUseTool: async (name, input) =>
      tools.includes(name)
        ? { behavior: "allow", updatedInput: input }
        : { behavior: "deny", message: `${name} is not one of this agent's tools` },
    hooks: { PreToolUse: [{ hooks: [createToolGuard(policy, emit)], onFailure: "block" }] },
    abortController,
    // RUN_MARKER is inherited by every process the agent starts (see processes.ts).
    env: { ...(deps.env ?? process.env), CLAUDE_AGENT_SDK_CLIENT_APP: "ac2-runner/0.1.0", [RUN_MARKER]: req.runId },
  };

  const runTurn = async (prompt: string, options: Options): Promise<TurnOutcome> => {
    const out: TurnOutcome = { sessionId: null, finalText: null, error: null };
    let lastAssistantText: string | null = null;
    try {
      for await (const msg of deps.query({ prompt, options })) {
        emit("sdk", msg);
        if ("session_id" in msg && typeof msg.session_id === "string") out.sessionId = msg.session_id;
        if (msg.type === "assistant") lastAssistantText = assistantText(msg) ?? lastAssistantText;
        if (msg.type === "result") {
          if (msg.subtype === "success" && !msg.is_error) out.finalText = msg.result;
          else out.error = msg.subtype === "success" ? msg.result : `run ended with ${msg.subtype}`;
        }
      }
    } catch (err) {
      out.error = signal.aborted ? "stopped" : err instanceof Error ? err.message : String(err);
    }
    out.finalText ??= lastAssistantText;
    return out;
  };

  let report: Report;
  const first = await runTurn(buildPrompt(req), { ...baseOptions, maxTurns: req.maxTurns });
  let sessionId = first.sessionId;

  if (signal.aborted) {
    report = failedReport("stopped");
  } else {
    const extracted = first.finalText ? extractReport(first.finalText) : ({ ok: false, error: first.error ?? "no final message" } as const);
    if (extracted.ok) {
      report = extracted.report;
    } else if (first.error) {
      // The turn itself failed (API/auth error, max turns, crash): asking for a report won't help,
      // and the real cause must reach the orchestrator instead of a generic "invalid report".
      report = failedReport(first.error);
    } else if (sessionId && first.finalText !== null) {
      // Exactly one follow-up turn asking for a valid report (SPEC §4.3 step 6).
      emit("report.retry", { error: extracted.error });
      const retry = await runTurn(buildReportRetryPrompt(extracted.error), { ...baseOptions, resume: sessionId, maxTurns: 2 });
      sessionId = retry.sessionId ?? sessionId;
      const second = retry.finalText ? extractReport(retry.finalText) : null;
      report = second?.ok ? second.report : failedReport(signal.aborted ? "stopped" : "invalid report");
    } else {
      report = failedReport(first.error ?? "invalid report");
    }
  }

  // Servers the agent forgot to stop would block ports for the next agent.
  const leftovers = await (deps.stopLeftovers ?? stopRunProcesses)(req.runId).catch(() => []);
  if (leftovers.length) emit("cleanup", { processes: leftovers });

  const { commitSha, violations } = await finalize(req, report, policy, deps);
  if (violations.length) report = { ...report, policyViolations: violations };
  const result: RunResult = { report, commitSha, sessionId };
  emit("result", result);
  return result;
}

const MAX_REVERT_PASSES = 3;

/**
 * Post-run policy check (SPEC §4.3 step 7), then the commit. Catches writes made through
 * Bash, which the hook cannot see:
 * - changed paths outside the policy are restored / deleted. Repeated until stable, because
 *   reverting a tampered .gitignore can reveal files it was hiding;
 * - git-ignored files that an explicit rule denies are deleted, since they would never show up
 *   in a commit but later runs would still load them.
 */
async function finalize(
  req: RunRequest,
  report: Report,
  policy: WritePolicyChecker,
  deps: RunnerDeps,
): Promise<{ commitSha: string | null; violations: string[] }> {
  const { git, emit } = deps;
  const violations = new Set<string>();
  try {
    for (let pass = 0; pass < MAX_REVERT_PASSES; pass++) {
      const bad = (await git.changedFiles()).filter((p) => !policy.check(p).allowed);
      if (!bad.length) break;
      await git.revert(bad);
      bad.forEach((p) => violations.add(p));
    }
    // .claude/ is wiped and rebuilt by the server before every run, so it is not checked here.
    const hidden = (await git.ignoredFiles()).filter((p) => !p.startsWith(".claude") && policy.isExplicitlyDenied(p));
    if (hidden.length) {
      await git.revert(hidden);
      hidden.forEach((p) => violations.add(p));
    }
    if (violations.size) {
      emit("policy.reverted", { paths: [...violations], reason: "changed outside the agent's write policy" });
    }

    const firstLine = report.summary.split("\n")[0]!.trim().slice(0, 200);
    const prefix = report.status === "done" ? "" : `(${report.status}) `;
    const sha = await git.commitAll(`[${req.agent}] ${prefix}${firstLine}`, {
      name: `ac2-${req.agent}`,
      email: `ac2-${req.agent}@ac2.local`,
    });
    if (sha) emit("commit", { sha, message: firstLine });
    return { commitSha: sha, violations: [...violations] };
  } catch (err) {
    emit("runner.error", { message: `finalize failed: ${err instanceof Error ? err.message : String(err)}` });
    return { commitSha: null, violations: [...violations] };
  }
}

function assistantText(msg: Extract<SDKMessage, { type: "assistant" }>): string | null {
  const text = msg.message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n");
  return text.length ? text : null;
}
