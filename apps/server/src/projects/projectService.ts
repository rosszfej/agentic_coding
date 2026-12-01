import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import type { Phase, Project, ProjectCreate, ProjectUpdate } from "@ac2/shared";
import type { Db } from "../db/client.js";
import type { WorkspaceRuntime } from "../docker/workspaceRuntime.js";
import { projects } from "../db/schema.js";
import { HttpError } from "../http/errors.js";
import type { SettingsService } from "../settings/settingsService.js";

export type ProjectRow = typeof projects.$inferSelect;

/** Ignored in every generated project (SPEC §4.3 step 2 + node-ts-stack conventions). */
const GITIGNORE = ["node_modules", "dist", "data", ".claude", "test-results", "playwright-report", ".env", ".env.*", ""].join("\n");

/** Git commands that initialise a project, run inside its container (never on the host). */
const INIT_REPO: string[][] = [
  ["git", "init", "-q", "-b", "main"],
  ["git", "add", "-A"],
  ["git", "-c", "core.hooksPath=/dev/null", "-c", "user.name=ac2", "-c", "user.email=ac2@ac2.local",
    "commit", "-q", "--no-verify", "-m", "[ac2] Initialize project"],
];

/**
 * Projects: DB row + folder (= the generated app's git repo) + workspace container.
 * The server never runs git against a project folder (SPEC §12.1: an agent controls
 * .git/config and hooks there); repo setup happens via `docker exec` in the container.
 */
export class ProjectService {
  constructor(
    private readonly db: Db,
    private readonly settings: SettingsService,
    private readonly projectsDir: string,
    private readonly runtime: WorkspaceRuntime,
  ) {}

  list(): Project[] {
    return this.db.select().from(projects).orderBy(desc(projects.updatedAt)).all().map(toDto);
  }

  get(id: string): Project {
    return toDto(this.getRow(id));
  }

  getRow(id: string): ProjectRow {
    const row = this.db.select().from(projects).where(eq(projects.id, id)).get();
    if (!row) throw new HttpError(404, "project_not_found", `Project ${id} not found`);
    return row;
  }

  /** Finds a project by id or slug (CLI convenience). */
  find(idOrSlug: string): ProjectRow | undefined {
    return (
      this.db.select().from(projects).where(eq(projects.id, idOrSlug)).get() ??
      this.db.select().from(projects).where(eq(projects.slug, idOrSlug)).get()
    );
  }

  dirOf(row: Pick<ProjectRow, "slug">): string {
    return resolve(this.projectsDir, row.slug);
  }

  async create(input: ProjectCreate): Promise<Project> {
    const defaults = this.settings.get();
    const id = randomUUID();
    const slug = this.uniqueSlug(input.name);
    const dir = this.dirOf({ slug });

    writeSeedFiles(dir, input.idea);
    let container: { containerId: string; previewPort: number | null };
    try {
      container = await this.runtime.ensureRunning({ projectId: id, dir });
      for (const argv of INIT_REPO) {
        const r = await this.runtime.exec({ projectId: id, dir }, argv);
        if (r.exitCode !== 0) throw new Error(`${argv.slice(0, 2).join(" ")} failed: ${(r.stderr || r.stdout).trim()}`);
      }
    } catch (err) {
      await this.runtime.remove(id).catch(() => undefined);
      rmSync(dir, { recursive: true, force: true });
      throw new HttpError(
        503,
        "workspace_unavailable",
        `Could not set up the project's workspace container: ${err instanceof Error ? err.message : String(err)}. ` +
          "Is Docker running and the workspace image built (Settings → Build workspace image)?",
      );
    }
    try {
      this.db
        .insert(projects)
        .values({
          id,
          slug,
          name: input.name,
          idea: input.idea,
          gatesJson: { ...defaults.gateDefaults, ...input.gates },
          maxFixRounds: input.maxFixRounds ?? defaults.maxFixRounds,
          containerId: container.containerId,
          previewPort: container.previewPort,
        })
        .run();
    } catch (err) {
      await this.runtime.remove(id).catch(() => undefined);
      rmSync(dir, { recursive: true, force: true });
      throw err;
    }
    return this.get(id);
  }

  update(id: string, patch: ProjectUpdate): Project {
    const row = this.getRow(id);
    this.db
      .update(projects)
      .set({
        name: patch.name ?? row.name,
        gatesJson: { ...row.gatesJson, ...patch.gates },
        maxFixRounds: patch.maxFixRounds ?? row.maxFixRounds,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(projects.id, id))
      .run();
    return this.get(id);
  }

  setContainer(id: string, containerId: string, previewPort: number | null): void {
    this.db.update(projects).set({ containerId, previewPort }).where(eq(projects.id, id)).run();
  }

  setPhase(id: string, phase: Phase): Project {
    this.getRow(id);
    this.db.update(projects).set({ phase, updatedAt: new Date().toISOString() }).where(eq(projects.id, id)).run();
    return this.get(id);
  }

  setSession(id: string, sessionId: string | null): void {
    this.db.update(projects).set({ orchestratorSessionId: sessionId }).where(eq(projects.id, id)).run();
  }

  /**
   * Atomically uses one fix round if the limit allows it (SPEC §5.2). The check and the
   * increment are one UPDATE, so parallel `fix` delegations can never exceed the limit.
   */
  tryConsumeFixRound(id: string): boolean {
    const res = this.db
      .update(projects)
      .set({ fixRoundsUsed: sql`${projects.fixRoundsUsed} + 1`, updatedAt: new Date().toISOString() })
      .where(and(eq(projects.id, id), lt(projects.fixRoundsUsed, projects.maxFixRounds)))
      .run();
    return res.changes === 1;
  }

  /** "Allow N more fix rounds": raises the project's limit. */
  addFixRounds(id: string, add: number): Project {
    this.getRow(id);
    this.db
      .update(projects)
      .set({ maxFixRounds: sql`${projects.maxFixRounds} + ${add}`, updatedAt: new Date().toISOString() })
      .where(eq(projects.id, id))
      .run();
    return this.get(id);
  }

  touch(id: string): void {
    this.db.update(projects).set({ updatedAt: new Date().toISOString() }).where(eq(projects.id, id)).run();
  }

  /** Deletes the row (cascades to runs, events, …). The folder is kept unless `purge`. */
  delete(id: string, purge: boolean): void {
    const row = this.getRow(id);
    this.db.delete(projects).where(eq(projects.id, id)).run();
    if (purge) rmSync(this.dirOf(row), { recursive: true, force: true });
  }

  /** Slug unique among rows AND existing folders (folders of deleted projects are kept). */
  private uniqueSlug(name: string): string {
    const base =
      name
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40) || "project";
    for (let n = 1; ; n++) {
      const slug = n === 1 ? base : `${base}-${n}`;
      const taken = this.db.select({ id: projects.id }).from(projects).where(eq(projects.slug, slug)).get();
      if (!taken && !existsSync(this.dirOf({ slug }))) return slug;
    }
  }
}

/** Files of the initial commit, written on the host (plain files, no git). */
function writeSeedFiles(dir: string, idea: string): void {
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(join(dir, ".gitignore"), GITIGNORE);
  writeFileSync(join(dir, "docs/IDEA.md"), `# Idea\n\n${idea.trim()}\n`);
}

function toDto(row: ProjectRow): Project {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    idea: row.idea,
    phase: row.phase,
    gates: row.gatesJson,
    maxFixRounds: row.maxFixRounds,
    fixRoundsUsed: row.fixRoundsUsed,
    containerId: row.containerId,
    previewPort: row.previewPort,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
