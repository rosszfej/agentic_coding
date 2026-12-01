import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildLlmEnv, MissingCredentialError } from "../src/llm/credentials.js";
import { maskSecret, SecretStore } from "../src/secrets/secretStore.js";

describe("buildLlmEnv", () => {
  let dir: string;
  let secrets: SecretStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ac2-cred-"));
    secrets = new SecretStore(join(dir, "secrets.json"));
    secrets.update({ anthropicApiKey: "sk-ant-key-0000000000", claudeOauthToken: "sk-ant-oat-1111111111" });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const hostEnv = {
    PATH: "/usr/bin",
    ANTHROPIC_API_KEY: "host-key",
    CLAUDE_CODE_OAUTH_TOKEN: "host-token",
    ANTHROPIC_AUTH_TOKEN: "host-auth",
  };

  it("api_key mode sets only ANTHROPIC_API_KEY, from the store", () => {
    const env = buildLlmEnv(hostEnv, "api_key", secrets);
    expect(env.ANTHROPIC_API_KEY).toBe("sk-ant-key-0000000000");
    expect(env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
    expect(env).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
    expect(env.PATH).toBe("/usr/bin");
  });

  it("subscription mode sets only CLAUDE_CODE_OAUTH_TOKEN", () => {
    const env = buildLlmEnv(hostEnv, "subscription", secrets);
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe("sk-ant-oat-1111111111");
    expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
  });

  it("never falls back to a host credential when the store has none", () => {
    secrets.update({ anthropicApiKey: null });
    expect(() => buildLlmEnv(hostEnv, "api_key", secrets)).toThrow(MissingCredentialError);
  });
});

describe("maskSecret", () => {
  it("keeps a recognisable prefix and the last 4 chars", () => {
    expect(maskSecret("sk-ant-api03-verylongsecret-ABCD")).toBe("sk-ant-…ABCD");
  });
  it("fully masks short values", () => {
    expect(maskSecret("short")).toBe("••••");
  });
});
