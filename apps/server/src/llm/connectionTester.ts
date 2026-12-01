import { tmpdir } from "node:os";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { LlmMode, TestConnectionResponse } from "@ac2/shared";
import type { SecretStore } from "../secrets/secretStore.js";
import { buildLlmEnv, MissingCredentialError } from "./credentials.js";

export interface ConnectionTester {
  test(mode: LlmMode): Promise<TestConnectionResponse>;
}

const TEST_MODEL = "claude-haiku-5-5";
const TIMEOUT_MS = 60_000;

/** Runs one tiny, tool-less, non-persisted Agent SDK query with the mode's credential. */
export class SdkConnectionTester implements ConnectionTester {
  constructor(
    private readonly secrets: SecretStore,
    private readonly baseEnv: NodeJS.ProcessEnv = process.env,
  ) {}

  async test(mode: LlmMode): Promise<TestConnectionResponse> {
    const started = Date.now();
    const fail = (error: string): TestConnectionResponse => ({
      ok: false,
      mode,
      model: TEST_MODEL,
      durationMs: Date.now() - started,
      error,
    });

    let env: Record<string, string>;
    try {
      env = buildLlmEnv(this.baseEnv, mode, this.secrets);
    } catch (err) {
      if (err instanceof MissingCredentialError) return fail(err.message);
      throw err;
    }

    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), TIMEOUT_MS);
    try {
      const stream = query({
        prompt: "Reply with the single word OK.",
        options: {
          model: TEST_MODEL,
          maxTurns: 1,
          tools: [],
          settingSources: [],
          persistSession: false,
          cwd: tmpdir(),
          env: { ...env, CLAUDE_AGENT_SDK_CLIENT_APP: "ac2/0.1.0" },
          abortController,
        },
      });
      for await (const msg of stream) {
        if (msg.type !== "result") continue;
        if (msg.subtype === "success" && !msg.is_error) {
          return { ok: true, mode, model: TEST_MODEL, durationMs: Date.now() - started };
        }
        return fail(msg.subtype === "success" ? msg.result : `query ended with ${msg.subtype}`);
      }
      return fail("no result message received");
    } catch (err) {
      if (abortController.signal.aborted) return fail(`timed out after ${TIMEOUT_MS / 1000}s`);
      return fail(err instanceof Error ? err.message : String(err));
    } finally {
      clearTimeout(timer);
    }
  }
}
