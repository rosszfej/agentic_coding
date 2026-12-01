import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export interface Git {
  /** Paths (workspace-relative, POSIX) changed since HEAD, including untracked; ignored files excluded. */
  changedFiles(): Promise<string[]>;
  /** Git-ignored paths present in the work tree (directories collapsed, with a trailing "/"). */
  ignoredFiles(): Promise<string[]>;
  /** Restores tracked paths to HEAD and deletes untracked ones. */
  revert(paths: string[]): Promise<void>;
  /** Stages everything and commits; returns the sha, or null when there was nothing to commit. */
  commitAll(message: string, author: { name: string; email: string }): Promise<string | null>;
}

export class CliGit implements Git {
  constructor(private readonly cwd: string) {}

  private async git(args: string[]): Promise<string> {
    const { stdout } = await exec("git", args, { cwd: this.cwd, maxBuffer: 32 * 1024 * 1024 });
    return stdout;
  }

  async changedFiles(): Promise<string[]> {
    const out = await this.git(["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    const entries = out.split("\0").filter(Boolean);
    const paths: string[] = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      const code = entry.slice(0, 2);
      paths.push(entry.slice(3));
      if (code.startsWith("R") || code.startsWith("C")) i++; // skip rename/copy source
    }
    return paths;
  }

  async ignoredFiles(): Promise<string[]> {
    const out = await this.git(["status", "--porcelain=v1", "-z", "--ignored=matching", "--untracked-files=normal"]);
    return out
      .split("\0")
      .filter((e) => e.startsWith("!! "))
      .map((e) => e.slice(3));
  }

  async revert(paths: string[]): Promise<void> {
    if (paths.length === 0) return;
    const tracked = new Set((await this.git(["ls-files", "-z", "--", ...paths])).split("\0").filter(Boolean));
    const restore = paths.filter((p) => tracked.has(p));
    if (restore.length) await this.git(["checkout", "HEAD", "--", ...restore]);
    for (const p of paths.filter((x) => !tracked.has(x))) await rm(resolve(this.cwd, p), { force: true, recursive: true });
  }

  async commitAll(message: string, author: { name: string; email: string }): Promise<string | null> {
    await this.git(["add", "-A"]);
    const staged = await this.git(["diff", "--cached", "--name-only"]);
    if (!staged.trim()) return null;
    // Hooks disabled entirely (SPEC §4.3 step 8): --no-verify alone still runs post-commit.
    await this.git([
      "-c", "core.hooksPath=/dev/null",
      "-c", `user.name=${author.name}`,
      "-c", `user.email=${author.email}`,
      "commit", "--no-verify", "-q", "-m", message,
    ]);
    return (await this.git(["rev-parse", "HEAD"])).trim();
  }
}
