import { SECRET_FOR_MODE, type LlmMode } from "@ac2/shared";
import type { SecretStore } from "../secrets/secretStore.js";

/** Env var each mode uses (SPEC §8). */
export const CREDENTIAL_ENV: Record<LlmMode, string> = {
  api_key: "ANTHROPIC_API_KEY",
  subscription: "CLAUDE_CODE_OAUTH_TOKEN",
};

/** Every variable that could carry Anthropic credentials; all are stripped before one is set. */
const CREDENTIAL_VARS = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN"];

export class MissingCredentialError extends Error {
  constructor(readonly mode: LlmMode) {
    super(
      mode === "api_key"
        ? "No Anthropic API key configured."
        : "No Claude subscription token configured (run `claude setup-token` and paste the token).",
    );
    this.name = "MissingCredentialError";
  }
}

/** The single credential variable for a run, or throws if it is not configured. */
export function credentialFor(mode: LlmMode, secrets: SecretStore): { name: string; value: string } {
  const value = secrets.get(SECRET_FOR_MODE[mode]);
  if (!value) throw new MissingCredentialError(mode);
  return { name: CREDENTIAL_ENV[mode], value };
}

/**
 * Builds an env with exactly one credential variable set (SPEC §8): any credential
 * inherited from `base` is removed so the host's own login can never leak into a run.
 */
export function buildLlmEnv(
  base: NodeJS.ProcessEnv,
  mode: LlmMode,
  secrets: SecretStore,
): Record<string, string> {
  const { name, value } = credentialFor(mode, secrets);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v !== undefined && !CREDENTIAL_VARS.includes(k)) env[k] = v;
  }
  env[name] = value;
  return env;
}
