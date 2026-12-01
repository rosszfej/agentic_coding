import { z } from "zod";
import { RunKind, SubAgentId, WritePolicy } from "./domain.js";
import { Report } from "./report.js";

/**
 * Everything ac2-runner needs for one run, written as one JSON line to its stdin (SPEC §4.3 step 1).
 * Credentials are NOT part of it: they arrive as exec env vars only.
 */
export const RunRequest = z.object({
  runId: z.string().min(1),
  agent: SubAgentId,
  kind: RunKind,
  task: z.string().min(1),
  /** Files the orchestrator declared as this run's write scope (informational for the agent). */
  files: z.array(z.string()).optional(),
  roleSkill: z.object({
    name: z.string(),
    versionId: z.string(),
    /** Markdown body without frontmatter; appended to the claude_code system prompt. */
    body: z.string().min(1),
  }),
  /** Names of library skills materialised under /workspace/.claude/skills/. */
  librarySkills: z.array(z.string()),
  model: z.string().min(1),
  maxTurns: z.number().int().positive(),
  allowedTools: z.array(z.string()),
  writePolicy: WritePolicy,
  /** Defaults to /workspace; overridable for tests. */
  cwd: z.string().default("/workspace"),
});
export type RunRequest = z.infer<typeof RunRequest>;
export type RunRequestInput = z.input<typeof RunRequest>;

/** Where library skills are materialised, relative to the workspace root. */
export const LIBRARY_SKILLS_DIR = ".claude/skills";

/** Final line the runner prints: the run's outcome. */
export const RunResult = z.object({
  report: Report,
  commitSha: z.string().nullable(),
  sessionId: z.string().nullable(),
});
export type RunResult = z.infer<typeof RunResult>;

/**
 * Typed payloads of runner NDJSON lines (`RunnerLine.type` → payload).
 * `sdk` carries a raw Agent SDK message; the rest are runner-level facts.
 */
export const RunnerEventPayloads = {
  "runner.started": z.object({ agent: SubAgentId, kind: RunKind, model: z.string() }),
  sdk: z.unknown(),
  "policy.denied": z.object({ tool: z.string(), path: z.string().optional(), command: z.string().optional(), reason: z.string() }),
  "policy.reverted": z.object({ paths: z.array(z.string()), reason: z.string() }),
  /** Written by the server's proxy (not the runner) into the run's event stream. */
  "proxy.request": z.object({ route: z.enum(["llm", "connect"]), target: z.string(), allowed: z.boolean(), reason: z.string().optional() }),
  "bash.command": z.object({ command: z.string() }),
  "report.retry": z.object({ error: z.string() }),
  /** Processes the run left running, stopped by the runner before the commit. */
  cleanup: z.object({ processes: z.array(z.object({ pid: z.number(), command: z.string() })) }),
  commit: z.object({ sha: z.string(), message: z.string() }),
  "runner.error": z.object({ message: z.string() }),
  result: RunResult,
} as const;
export type RunnerEventType = keyof typeof RunnerEventPayloads;
