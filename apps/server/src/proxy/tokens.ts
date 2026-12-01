import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { LlmMode } from "@ac2/shared";

export interface RunTokenInfo {
  runId: string;
  projectId: string;
  /** Mode at run start: decides which real credential the proxy injects. */
  mode: LlmMode;
}

/**
 * Per-run LLM tokens (SPEC §4.3 step 3, §4.6). A token is valid only while its run is active.
 * The prefix mimics the real credential's shape so the CLI in the container treats it normally.
 */
export class RunTokenRegistry {
  private readonly byToken = new Map<string, RunTokenInfo>();
  private readonly byRun = new Map<string, string>();

  issue(info: RunTokenInfo): string {
    const prefix = info.mode === "subscription" ? "sk-ant-oat01-ac2run-" : "sk-ant-api03-ac2run-";
    const token = prefix + randomBytes(32).toString("base64url");
    this.byToken.set(token, info);
    this.byRun.set(info.runId, token);
    return token;
  }

  lookup(token: string): RunTokenInfo | undefined {
    return this.byToken.get(token);
  }

  revoke(runId: string): void {
    const token = this.byRun.get(runId);
    if (token) this.byToken.delete(token);
    this.byRun.delete(runId);
  }
}

/**
 * Container identity for the forward-proxy route: HTTPS_PROXY carries
 * `<projectId>:<hmac(projectId)>`, so denied requests can be attributed to a project and no
 * other local process can use the proxy as a relay. The key survives restarts (file, 0600),
 * so existing containers keep working.
 */
export class ContainerAuth {
  private readonly key: Buffer;

  constructor(keyPath: string) {
    if (!existsSync(keyPath)) {
      mkdirSync(dirname(keyPath), { recursive: true });
      writeFileSync(keyPath, randomBytes(32).toString("hex"), { mode: 0o600 });
    }
    chmodSync(keyPath, 0o600);
    this.key = Buffer.from(readFileSync(keyPath, "utf8").trim(), "hex");
  }

  secretFor(projectId: string): string {
    return createHmac("sha256", this.key).update(projectId).digest("base64url");
  }

  /** Returns the project id if `Proxy-Authorization: Basic …` is valid. */
  verify(header: string | undefined): string | null {
    if (!header?.startsWith("Basic ")) return null;
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const sep = decoded.indexOf(":");
    if (sep <= 0) return null;
    const projectId = decoded.slice(0, sep);
    const given = Buffer.from(decodeURIComponent(decoded.slice(sep + 1)));
    const expected = Buffer.from(this.secretFor(projectId));
    return given.length === expected.length && timingSafeEqual(given, expected) ? projectId : null;
  }
}
