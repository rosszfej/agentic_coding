import { open, readdir, realpath, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { HttpError } from "../http/errors.js";

const HIDDEN = new Set(["node_modules", ".git", ".claude", "dist", "test-results", "playwright-report"]);
const MAX_ENTRIES = 2000;
export const DEFAULT_MAX_BYTES = 64 * 1024;

export interface FileEntry {
  path: string;
  type: "file" | "dir";
  size?: number;
}

/**
 * Read-only access to a project folder (SPEC §4.2 list_files/read_file, §12 path traversal).
 * Every path is resolved with realpath and must stay inside the project root, so `..` and
 * symlinks pointing outside are rejected.
 */
export class ProjectFiles {
  async safePath(root: string, path = ""): Promise<string> {
    const realRoot = await realpath(root);
    let target: string;
    try {
      target = await realpath(resolve(realRoot, path.replace(/^\/+/, "")));
    } catch {
      throw new HttpError(404, "file_not_found", `No such file or directory: ${path}`);
    }
    if (target !== realRoot && !target.startsWith(realRoot + sep)) {
      throw new HttpError(400, "path_outside_project", "Path must stay inside the project folder");
    }
    return target;
  }

  /** Recursive listing, skipping dependency/build/VCS folders. */
  async list(root: string, path = ""): Promise<{ entries: FileEntry[]; truncated: boolean }> {
    const realRoot = await realpath(root);
    const start = await this.safePath(root, path);
    const entries: FileEntry[] = [];
    const walk = async (dir: string): Promise<void> => {
      const items = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
      for (const item of items) {
        if (entries.length >= MAX_ENTRIES) return;
        if (HIDDEN.has(item.name)) continue;
        const abs = join(dir, item.name);
        const rel = relative(realRoot, abs).split(sep).join("/");
        if (item.isDirectory()) {
          entries.push({ path: rel, type: "dir" });
          await walk(abs);
        } else if (item.isFile()) {
          entries.push({ path: rel, type: "file", size: (await stat(abs)).size });
        }
      }
    };
    await walk(start);
    return { entries, truncated: entries.length >= MAX_ENTRIES };
  }

  async read(root: string, path: string, maxBytes = DEFAULT_MAX_BYTES): Promise<{ path: string; content: string; size: number; truncated: boolean }> {
    const abs = await this.safePath(root, path);
    const info = await stat(abs);
    if (!info.isFile()) throw new HttpError(400, "not_a_file", `${path} is not a file`);
    const handle = await open(abs, "r");
    try {
      const length = Math.min(info.size, maxBytes);
      const buf = Buffer.alloc(length);
      await handle.read(buf, 0, length, 0);
      return { path, content: buf.toString("utf8"), size: info.size, truncated: info.size > maxBytes };
    } finally {
      await handle.close();
    }
  }
}
