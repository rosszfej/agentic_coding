import type { Options, query as sdkQuery, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Report, RunRequest, RunResult } from "@ac2/shared";
import type { Emit } from "./emit.js";
import type { Git } from "./git.js";
import { buildPrompt, buildReportRetryPrompt } from "./prompt.js";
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

  const baseOptions: Options = {
    cwd: req.cwd,
    model: req.model,
    systemPrompt: { type: "preset", preset: "claude_code", append: req.roleSkill.body },
    settingSources: ["project"],
    skills: req.librarySkills,
    tools: req.allowedTools,
    allowedTools: req.allowedTools,
    permissionMode: "acceptEdits",
    hooks: { PreToolUse: [{ hooks: [createToolGuard(policy, emit)], onFailure: "block" }] },
    abortController,
    env: { ...(deps.env ?? process.env), CLAUDE_AGENT_SDK_CLIENT_APP: "ac2-runner/0.1.0" },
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

  const commitSha = await finalize(req, report, policy, deps);
  const result: RunResult = { report, commitSha, sessionId };
  emit("result", result);
  return result;
}

/** Reverts changes that violate the write policy (e.g. made via Bash), then commits the rest. */
async function finalize(req: RunRequest, report: Report, policy: WritePolicyChecker, deps: RunnerDeps): Promise<string | null> {
  const { git, emit } = deps;
  try {
    const violations = (await git.changedFiles()).filter((p) => !policy.check(p).allowed);
    if (violations.length) {
      await git.revert(violations);
      emit("policy.reverted", { paths: violations, reason: "changed outside the agent's write policy" });
    }
    const firstLine = report.summary.split("\n")[0]!.trim().slice(0, 200);
    const prefix = report.status === "done" ? "" : `(${report.status}) `;
    const sha = await git.commitAll(`[${req.agent}] ${prefix}${firstLine}`, {
      name: `ac2-${req.agent}`,
      email: `ac2-${req.agent}@ac2.local`,
    });
    if (sha) emit("commit", { sha, message: firstLine });
    return sha;
  } catch (err) {
    emit("runner.error", { message: `finalize failed: ${err instanceof Error ? err.message : String(err)}` });
    return null;
  }
}

function assistantText(msg: Extract<SDKMessage, { type: "assistant" }>): string | null {
  const text = msg.message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n");
  return text.length ? text : null;
}
