import { z } from "zod";
import { AgentId, AgentSettings, ApprovalStatus, GateId, Gates, MessageRole, Phase, RunKind, RunStatus, SkillKind, SkillVersionSource, SubAgentId } from "./domain.js";
import { Report } from "./report.js";
import { GlobalSettings, LlmMode, SecretStatus } from "./settings.js";

/** Standard error body for every non-2xx API response. */
export const ApiError = z.object({
  error: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
});
export type ApiError = z.infer<typeof ApiError>;

export const HealthResponse = z.object({
  ok: z.literal(true),
  version: z.string(),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

/** GET /api/settings */
export const SettingsResponse = z.object({
  settings: GlobalSettings,
  secrets: z.object({
    anthropicApiKey: SecretStatus,
    claudeOauthToken: SecretStatus,
  }),
  server: z.object({
    dataDir: z.string(),
    host: z.string(),
    port: z.number().int(),
    /** false → UI shows the "no login, exposed on network" warning banner (SPEC §12). */
    hostIsLoopback: z.boolean(),
  }),
});
export type SettingsResponse = z.infer<typeof SettingsResponse>;

/**
 * PUT /api/settings — partial update.
 * Secrets: a string sets the value, null clears it, absent leaves it unchanged.
 */
export const SettingsUpdate = z.object({
  settings: GlobalSettings.partial().optional(),
  secrets: z
    .object({
      anthropicApiKey: z.string().trim().min(1).nullable().optional(),
      claudeOauthToken: z.string().trim().min(1).nullable().optional(),
    })
    .optional(),
});
export type SettingsUpdate = z.infer<typeof SettingsUpdate>;

/** POST /api/settings/test-connection — mode defaults to the active one. */
export const TestConnectionRequest = z.object({
  mode: LlmMode.optional(),
});
export type TestConnectionRequest = z.infer<typeof TestConnectionRequest>;

export const TestConnectionResponse = z.object({
  ok: z.boolean(),
  mode: LlmMode,
  model: z.string(),
  durationMs: z.number(),
  error: z.string().optional(),
});
export type TestConnectionResponse = z.infer<typeof TestConnectionResponse>;

export const DockerBuildState = z.object({
  state: z.enum(["idle", "building", "succeeded", "failed"]),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  error: z.string().nullable(),
  /** Last lines of build output. */
  logTail: z.array(z.string()),
});
export type DockerBuildState = z.infer<typeof DockerBuildState>;

/** GET /api/docker/status */
export const DockerStatusResponse = z.object({
  available: z.boolean(),
  version: z.string().nullable(),
  workspaceImage: z.object({
    name: z.string(),
    present: z.boolean(),
  }),
  build: DockerBuildState,
  error: z.string().optional(),
});
export type DockerStatusResponse = z.infer<typeof DockerStatusResponse>;

/* ---------- Projects & runs (M2) ---------- */

export const ProjectCreate = z.object({
  name: z.string().trim().min(1).max(100),
  idea: z.string().trim().min(1).max(20_000),
  /** Missing gates fall back to the global defaults. */
  gates: Gates.partial().optional(),
  maxFixRounds: z.number().int().min(0).max(100).optional(),
});
export type ProjectCreate = z.infer<typeof ProjectCreate>;

export const ProjectUpdate = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  gates: Gates.partial().optional(),
  maxFixRounds: z.number().int().min(0).max(100).optional(),
});
export type ProjectUpdate = z.infer<typeof ProjectUpdate>;

export const Project = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  idea: z.string(),
  phase: Phase,
  gates: Gates,
  maxFixRounds: z.number().int(),
  fixRoundsUsed: z.number().int(),
  containerId: z.string().nullable(),
  previewPort: z.number().int().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Project = z.infer<typeof Project>;

export const Run = z.object({
  id: z.string(),
  projectId: z.string(),
  agent: SubAgentId,
  kind: RunKind,
  task: z.string(),
  status: RunStatus,
  model: z.string(),
  skillVersionId: z.string().nullable(),
  /** Number of the role-skill version the run used (null: a project copy). Shown on run cards (AC5). */
  skillVersion: z.number().int().nullable(),
  report: Report.nullable(),
  commitSha: z.string().nullable(),
  /** When the orchestrator delegated it; the run may wait in the queue until startedAt. */
  queuedAt: z.string().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type Run = z.infer<typeof Run>;

export const RunEvent = z.object({
  seq: z.number().int(),
  type: z.string(),
  payload: z.unknown(),
  ts: z.string(),
});
export type RunEvent = z.infer<typeof RunEvent>;

/** Input of the orchestrator's `delegate` tool (SPEC §4.2); also used by the M2 CLI. */
export const DelegateInput = z.object({
  agent: SubAgentId,
  kind: RunKind,
  task: z.string().min(1),
  files: z.array(z.string()).optional(),
});
export type DelegateInput = z.infer<typeof DelegateInput>;

/* ---------- Orchestrator, chat, approvals (M3) ---------- */

export const ChatMessage = z.object({
  id: z.string(),
  projectId: z.string(),
  role: MessageRole,
  content: z.string(),
  createdAt: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

export const MessageCreate = z.object({ text: z.string().trim().min(1).max(20_000) });
export type MessageCreate = z.infer<typeof MessageCreate>;

export const Approval = z.object({
  id: z.string(),
  projectId: z.string(),
  gate: GateId,
  summary: z.string(),
  files: z.array(z.string()),
  status: ApprovalStatus,
  feedback: z.string().nullable(),
  createdAt: z.string(),
  resolvedAt: z.string().nullable(),
});
export type Approval = z.infer<typeof Approval>;

export const ApprovalResolve = z.object({
  approved: z.boolean(),
  feedback: z.string().trim().max(20_000).optional(),
});
export type ApprovalResolve = z.infer<typeof ApprovalResolve>;

export const FixRoundsAdd = z.object({ add: z.number().int().min(1).max(50) });
export type FixRoundsAdd = z.infer<typeof FixRoundsAdd>;

/** Live, non-persisted status of a project (GET /projects/:id/status, `orchestrator.status` event). */
export const ProjectLiveStatus = z.object({
  orchestratorBusy: z.boolean(),
  queuedMessages: z.number().int(),
  activeRunIds: z.array(z.string()),
  pendingApprovalIds: z.array(z.string()),
});
export type ProjectLiveStatus = z.infer<typeof ProjectLiveStatus>;

/** What `get_project_state` returns to the orchestrator (SPEC §4.2). */
export const ProjectState = z.object({
  phase: Phase,
  gates: Gates,
  fixRounds: z.object({ used: z.number().int(), max: z.number().int() }),
  runs: z.object({
    total: z.number().int(),
    active: z.number().int(),
    recent: z.array(
      z.object({ id: z.string(), agent: SubAgentId, kind: RunKind, status: RunStatus, summary: z.string().nullable() }),
    ),
  }),
  lastTestReport: z
    .object({
      runId: z.string(),
      passed: z.number().int(),
      failed: z.number().int(),
      skipped: z.number().int(),
      bugs: z.array(z.object({ id: z.string(), severity: z.enum(["blocker", "major", "minor"]), title: z.string() })),
    })
    .nullable(),
  openBugIds: z.array(z.string()),
  pendingApprovals: z.array(z.object({ id: z.string(), gate: GateId })),
});
export type ProjectState = z.infer<typeof ProjectState>;

/* ---------- Observability (M4) ---------- */

export const FileEntry = z.object({ path: z.string(), type: z.enum(["file", "dir"]), size: z.number().int().optional() });
export type FileEntry = z.infer<typeof FileEntry>;
export const FileList = z.object({ entries: z.array(FileEntry), truncated: z.boolean() });
export type FileList = z.infer<typeof FileList>;
export const FileContent = z.object({ path: z.string(), content: z.string(), size: z.number().int(), truncated: z.boolean() });
export type FileContent = z.infer<typeof FileContent>;

export const GitCommit = z.object({ sha: z.string(), author: z.string(), date: z.string(), subject: z.string() });
export type GitCommit = z.infer<typeof GitCommit>;
export const GitCommitDetail = GitCommit.extend({
  files: z.array(z.object({ status: z.string(), path: z.string() })),
});
export type GitCommitDetail = z.infer<typeof GitCommitDetail>;
/** One file of a commit, before and after (for the diff view). */
export const GitFileDiff = z.object({ path: z.string(), original: z.string(), modified: z.string() });
export type GitFileDiff = z.infer<typeof GitFileDiff>;

export const PreviewStatus = z.object({
  running: z.boolean(),
  /** Host URLs of the published container ports (dev server on 5173, `pnpm start` on 3000). */
  urls: z.object({ dev: z.string().nullable(), start: z.string().nullable() }),
  logTail: z.array(z.string()),
});
export type PreviewStatus = z.infer<typeof PreviewStatus>;

/** REQ → AC → TC → result, parsed from docs/SPEC.md, docs/TEST_PLAN.md and the latest report. */
export const TestCaseStatus = z.enum(["passed", "failed", "skipped", "not_run"]);
export type TestCaseStatus = z.infer<typeof TestCaseStatus>;
export const Traceability = z.object({
  requirements: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      removed: z.boolean(),
      criteria: z.array(
        z.object({
          id: z.string(),
          text: z.string(),
          tests: z.array(z.object({ id: z.string(), status: TestCaseStatus })),
        }),
      ),
    }),
  ),
  /** Report the statuses come from (e.g. docs/reports/test-run-3.json), or null if none yet. */
  report: z.string().nullable(),
  /**
   * "tests": exact, from the report's per-test list; "bugs": derived (a TC fails when a bug names
   * it), for reports without that list; null: no report yet.
   */
  basis: z.enum(["tests", "bugs"]).nullable(),
  docs: z.object({ spec: z.boolean(), testPlan: z.boolean() }),
});
export type Traceability = z.infer<typeof Traceability>;

/* ---------- Skills & agents (M5) ---------- */

export const SkillVersion = z.object({
  id: z.string(),
  /** 1-based number among the skill's global versions; null for a project's own copy. */
  number: z.number().int().nullable(),
  source: SkillVersionSource,
  projectId: z.string().nullable(),
  createdAt: z.string(),
  content: z.string(),
});
export type SkillVersion = z.infer<typeof SkillVersion>;

export const SkillSummary = z.object({
  name: z.string(),
  kind: SkillKind,
  agent: AgentId.nullable(),
  isDefault: z.boolean(),
  description: z.string(),
  latest: SkillVersion.omit({ content: true }),
});
export type SkillSummary = z.infer<typeof SkillSummary>;

export const SkillDetail = SkillSummary.extend({
  content: z.string(),
  /** Newest first: global versions and project copies. */
  versions: z.array(SkillVersion),
});
export type SkillDetail = z.infer<typeof SkillDetail>;

export const SkillContent = z.object({ content: z.string().min(1).max(200_000) });
export type SkillContent = z.infer<typeof SkillContent>;
export const SkillRestore = z.object({ versionId: z.string().min(1) });
export type SkillRestore = z.infer<typeof SkillRestore>;

/** A project's override of one skill (SPEC §6.3). `versionId: null` = uses the latest global version. */
export const SkillOverride = z.object({
  skill: z.string(),
  versionId: z.string().nullable(),
  versionNumber: z.number().int().nullable(),
  projectCopy: z.boolean(),
});
export type SkillOverride = z.infer<typeof SkillOverride>;
/** Pin an existing version, or save `content` as the project's own copy. */
export const SkillOverrideSet = z.union([z.object({ versionId: z.string().min(1) }), SkillContent]);
export type SkillOverrideSet = z.infer<typeof SkillOverrideSet>;

/** POST /skills/import — the zip travels base64-encoded, because mutating requests must be JSON. */
export const SkillImportRequest = z.object({ zipBase64: z.string().min(1).max(8_000_000) });
export type SkillImportRequest = z.infer<typeof SkillImportRequest>;

export const SkillImportResult = z.object({
  created: z.array(z.string()),
  updated: z.array(z.string()),
  unchanged: z.array(z.string()),
  errors: z.array(z.object({ path: z.string(), message: z.string() })),
});
export type SkillImportResult = z.infer<typeof SkillImportResult>;

export const AgentSettingsUpdate = AgentSettings.omit({ agent: true });
export type AgentSettingsUpdate = z.infer<typeof AgentSettingsUpdate>;

/** Tools offered on the Agents page (free text is not allowed: unknown names would silently do nothing). */
export const KNOWN_TOOLS = ["Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "Glob", "Grep", "Bash", "WebSearch", "TodoWrite"] as const;
