import { z } from "zod";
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

/** GET /api/docker/status */
export const DockerStatusResponse = z.object({
  available: z.boolean(),
  version: z.string().nullable(),
  workspaceImage: z.object({
    name: z.string(),
    present: z.boolean(),
  }),
  error: z.string().optional(),
});
export type DockerStatusResponse = z.infer<typeof DockerStatusResponse>;
