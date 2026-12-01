import { z } from "zod";

/** Agents known to ac2 (SPEC §1, §6.4). */
export const AGENT_IDS = ["orchestrator", "specifier", "test_writer", "coder", "tester"] as const;
export const AgentId = z.enum(AGENT_IDS);
export type AgentId = z.infer<typeof AgentId>;

/** Agents that run inside the workspace container via ac2-runner. */
export const SUB_AGENT_IDS = ["specifier", "test_writer", "coder", "tester"] as const;
export const SubAgentId = z.enum(SUB_AGENT_IDS);
export type SubAgentId = z.infer<typeof SubAgentId>;

/** Delegation kinds (SPEC §4.2). */
export const RunKind = z.enum(["initial", "update", "build", "fix", "verify"]);
export type RunKind = z.infer<typeof RunKind>;

export const RunStatus = z.enum(["queued", "running", "done", "blocked", "failed", "stopped"]);
export type RunStatus = z.infer<typeof RunStatus>;

/** Project phases (SPEC §4.2 `set_phase`). */
export const Phase = z.enum([
  "idea",
  "specifying",
  "test_planning",
  "building",
  "verifying",
  "fixing",
  "awaiting_user",
  "done",
  "stopped",
]);
export type Phase = z.infer<typeof Phase>;

/** Approval gates (SPEC §5.2). */
export const GATE_IDS = ["spec", "test_plan", "fix_round", "final"] as const;
export const GateId = z.enum(GATE_IDS);
export type GateId = z.infer<typeof GateId>;

export const Gates = z.object({
  spec: z.boolean(),
  test_plan: z.boolean(),
  fix_round: z.boolean(),
  final: z.boolean(),
});
export type Gates = z.infer<typeof Gates>;

export const ApprovalStatus = z.enum(["pending", "approved", "changes_requested"]);
export type ApprovalStatus = z.infer<typeof ApprovalStatus>;

export const MessageRole = z.enum(["user", "assistant", "system"]);
export type MessageRole = z.infer<typeof MessageRole>;

export const SkillKind = z.enum(["role", "library"]);
export type SkillKind = z.infer<typeof SkillKind>;

export const SkillVersionSource = z.enum(["seed", "user", "reset", "import"]);
export type SkillVersionSource = z.infer<typeof SkillVersionSource>;

/** Glob allow/deny lists enforced by the runner (SPEC §5.3). */
export const WritePolicy = z.object({
  allow: z.array(z.string()),
  deny: z.array(z.string()),
});
export type WritePolicy = z.infer<typeof WritePolicy>;

/** Per-agent settings, separate from skill text (SPEC §6.4). */
export const AgentSettings = z.object({
  agent: AgentId,
  model: z.string().min(1),
  maxTurns: z.number().int().positive(),
  /** null = no timeout (orchestrator). */
  timeoutS: z.number().int().positive().nullable(),
  allowedTools: z.array(z.string()),
  librarySkills: z.array(z.string()),
  /** null = not applicable (orchestrator). */
  writePolicy: WritePolicy.nullable(),
});
export type AgentSettings = z.infer<typeof AgentSettings>;

/** Models offered in the model dropdown; the field itself is free text. */
export const KNOWN_MODELS = [
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "claude-fable-5-2",
] as const;
