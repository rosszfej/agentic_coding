import { z } from "zod";
import { Gates, Phase, RunKind, RunStatus, SubAgentId } from "./domain.js";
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
  report: Report.nullable(),
  commitSha: z.string().nullable(),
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
