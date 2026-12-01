import { z } from "zod";
import { Gates } from "./domain.js";

/** LLM access mode (SPEC §8). */
export const LlmMode = z.enum(["api_key", "subscription"]);
export type LlmMode = z.infer<typeof LlmMode>;

export const ContainerLimits = z.object({
  cpus: z.number().positive().max(64),
  memoryMb: z.number().int().min(512).max(262_144),
  pids: z.number().int().min(64).max(65_536),
  idleStopMinutes: z.number().int().min(1).max(1440),
});
export type ContainerLimits = z.infer<typeof ContainerLimits>;

/** Global settings persisted in the `settings` table (one row per top-level key). */
export const GlobalSettings = z.object({
  llmMode: LlmMode,
  gateDefaults: Gates,
  maxFixRounds: z.number().int().min(0).max(100),
  maxConcurrentRuns: z.number().int().min(1).max(32),
  maxParallelAgents: z.number().int().min(1).max(16),
  /** Runaway cap: delegations per user chat message (SPEC §4.5). */
  maxRunsPerUserMessage: z.number().int().min(1).max(500),
  /** Domains containers may reach through the ac2 proxy (SPEC §4.6). "*.example.com" matches subdomains. */
  egressAllowlist: z.array(z.string().trim().toLowerCase().regex(/^(\*\.)?[a-z0-9.-]+$/, "domain or *.domain")),
  container: ContainerLimits,
});
export type GlobalSettings = z.infer<typeof GlobalSettings>;

export const DEFAULT_SETTINGS: GlobalSettings = {
  llmMode: "api_key",
  gateDefaults: { spec: true, test_plan: false, fix_round: false, final: true },
  maxFixRounds: 5,
  maxConcurrentRuns: 4,
  maxParallelAgents: 3,
  maxRunsPerUserMessage: 25,
  egressAllowlist: ["registry.npmjs.org"],
  container: { cpus: 2, memoryMb: 4096, pids: 512, idleStopMinutes: 30 },
};

/** Secret slots stored in secrets.json. */
export const SECRET_KEYS = ["anthropicApiKey", "claudeOauthToken"] as const;
export const SecretKey = z.enum(SECRET_KEYS);
export type SecretKey = z.infer<typeof SecretKey>;

/** Which secret each LLM mode needs. */
export const SECRET_FOR_MODE: Record<LlmMode, SecretKey> = {
  api_key: "anthropicApiKey",
  subscription: "claudeOauthToken",
};

/** What the browser may see about a secret: never the value itself. */
export const SecretStatus = z.object({
  set: z.boolean(),
  masked: z.string().nullable(),
});
export type SecretStatus = z.infer<typeof SecretStatus>;
