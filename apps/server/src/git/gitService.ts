import type { GitCommit, GitCommitDetail, GitFileDiff } from "@ac2/shared";
import type { WorkspaceRuntime, WorkspaceTarget } from "../docker/workspaceRuntime.js";
import { HttpError } from "../http/errors.js";

const SHA = /^[0-9a-f]{7,40}$/;
const FIELD = "\x1f";
const MAX_FILE_BYTES = 1024 * 1024;

/**
 * Read-only git views of a project. Every git command runs inside the project's container as
 * `ac2` (SPEC §12.1): an agent controls .git/config and hooks, so the host never runs git there.
 * Arguments are passed as argv (no shell), and shas/paths are validated.
 */
export class GitService {
  constructor(private readonly runtime: WorkspaceRuntime) {}

  async log(target: WorkspaceTarget, limit = 200): Promise<GitCommit[]> {
    const out = await this.git(target, ["log", `-n${limit}`, `--format=%H${FIELD}%an${FIELD}%aI${FIELD}%s`]);
    return out
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [sha = "", author = "", date = "", subject = ""] = line.split(FIELD);
        return { sha, author, date, subject };
      });
  }

  async commit(target: WorkspaceTarget, sha: string): Promise<GitCommitDetail> {
    checkSha(sha);
    const header = await this.git(target, ["show", "-s", `--format=%H${FIELD}%an${FIELD}%aI${FIELD}%s`, sha]);
    const [full = sha, author = "", date = "", subject = ""] = header.trim().split(FIELD);
    // --root: the first commit lists its files too.
    const names = await this.git(target, ["diff-tree", "--root", "--no-commit-id", "-r", "-M", "--name-status", sha]);
    const files = names
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        const parts = l.split("\t");
        return { status: parts[0]!.charAt(0), path: parts.at(-1)! };
      });
    return { sha: full, author, date, subject, files };
  }

  async fileDiff(target: WorkspaceTarget, sha: string, path: string): Promise<GitFileDiff> {
    checkSha(sha);
    if (!path || path.startsWith("-") || path.includes("\0") || path.split("/").includes("..")) {
      throw new HttpError(400, "invalid_path", "Invalid path");
    }
    const show = async (rev: string): Promise<string> => {
      const r = await this.runtime.exec(target, ["git", "show", `${rev}:${path}`]);
      return r.exitCode === 0 ? r.stdout.slice(0, MAX_FILE_BYTES) : ""; // missing on that side = added/deleted
    };
    const hasParent = (await this.runtime.exec(target, ["git", "rev-parse", "--verify", "--quiet", `${sha}^`])).exitCode === 0;
    return { path, original: hasParent ? await show(`${sha}^`) : "", modified: await show(sha) };
  }

  private async git(target: WorkspaceTarget, args: string[]): Promise<string> {
    await this.runtime.ensureRunning(target);
    const r = await this.runtime.exec(target, ["git", ...args]);
    if (r.exitCode !== 0) throw new HttpError(400, "git_failed", r.stderr.trim() || `git ${args[0]} failed`);
    return r.stdout;
  }
}

function checkSha(sha: string): void {
  if (!SHA.test(sha)) throw new HttpError(400, "invalid_commit", "Invalid commit sha");
}
