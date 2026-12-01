import { isAbsolute, relative, resolve, sep } from "node:path";
import picomatch from "picomatch";
import type { WritePolicy } from "@ac2/shared";

/**
 * Never writable by any agent, regardless of policy: git internals, and .claude/ because
 * project settings there are loaded by the SDK (settingSources: ["project"]) and could
 * otherwise be used to change an agent's own permissions or hooks.
 */
const ALWAYS_DENIED = [".git", ".git/**", ".claude", ".claude/**"];

export type WriteDecision =
  | { allowed: true; inWorkspace: boolean; rel: string | null }
  | { allowed: false; rel: string; reason: string };

/**
 * Write policy (SPEC §5.3): a path inside the workspace is writable only if it matches
 * an `allow` glob and no `deny` glob. Paths outside the workspace (e.g. /tmp) are
 * scratch space: allowed, never persisted.
 */
export class WritePolicyChecker {
  private readonly allow: (path: string) => boolean;
  private readonly deny: (path: string) => boolean;
  private readonly always: (path: string) => boolean;

  constructor(
    readonly policy: WritePolicy,
    private readonly workspace: string,
  ) {
    const opts = { dot: true };
    this.allow = policy.allow.length ? picomatch(policy.allow, opts) : () => false;
    this.deny = policy.deny.length ? picomatch(policy.deny, opts) : () => false;
    this.always = picomatch(ALWAYS_DENIED, opts);
  }

  check(path: string): WriteDecision {
    const abs = isAbsolute(path) ? resolve(path) : resolve(this.workspace, path);
    const rel = relative(this.workspace, abs);
    if (rel === "" || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
      return rel === "" ? this.denied(".", "the workspace root itself is not a file") : { allowed: true, inWorkspace: false, rel: null };
    }
    const posix = rel.split(sep).join("/");
    if (this.always(posix)) return this.denied(posix, "this path is managed by ac2");
    if (this.deny(posix)) return this.denied(posix, `matches a denied pattern (${this.policy.deny.join(", ")})`);
    if (!this.allow(posix)) return this.denied(posix, `outside your writable paths (${this.policy.allow.join(", ") || "none"})`);
    return { allowed: true, inWorkspace: true, rel: posix };
  }

  private denied(rel: string, why: string): WriteDecision {
    return { allowed: false, rel, reason: `Write to "${rel}" denied by ac2 write policy: ${why}.` };
  }
}
