import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type {
  SkillDetail,
  SkillImportResult,
  SkillOverride,
  SkillSummary,
  SkillVersion,
  SkillVersionSource,
} from "@ac2/shared";
import type { Db } from "../db/client.js";
import { projectSkillOverrides, skills, skillVersions } from "../db/schema.js";
import { HttpError } from "../http/errors.js";
import { parseSkill, SkillParseError } from "./skillFile.js";

type SkillRow = typeof skills.$inferSelect;
type VersionRow = typeof skillVersions.$inferSelect & { rowid: number };

const MAX_IMPORT_FILES = 200;

/**
 * Skills (SPEC §6.3): the DB is the source of truth after seeding; every save is a new,
 * immutable version. Project copies (projectId set) never become the global latest.
 * Order is insertion order (rowid): timestamps can collide within a millisecond.
 */
export class SkillStore {
  constructor(
    private readonly db: Db,
    private readonly skillsDir: string,
  ) {}

  list(): SkillSummary[] {
    return this.db
      .select()
      .from(skills)
      .orderBy(asc(skills.kind), asc(skills.name))
      .all()
      .map((s) => this.summary(s, this.versionRows(s.id)));
  }

  get(name: string): SkillDetail {
    const skill = this.skillRow(name);
    const rows = this.versionRows(skill.id);
    const latest = latestGlobal(rows);
    return {
      ...this.summary(skill, rows),
      content: latest.content,
      versions: rows
        .slice()
        .reverse()
        .map((r) => toVersion(r, rows)),
    };
  }

  /** PUT /skills/:name — a new global version. Name, kind and agent of a skill never change. */
  save(name: string, content: string, source: SkillVersionSource = "user"): SkillDetail {
    const skill = this.skillRow(name);
    this.validateFor(skill, content);
    this.insertVersion(skill.id, content, source, null);
    return this.get(name);
  }

  /** POST /skills — users create library skills only; each agent has exactly one role skill. */
  create(content: string): SkillDetail {
    const fm = this.parse(content).frontmatter;
    if (fm["ac2-kind"] !== "library") throw new HttpError(400, "invalid_skill", "New skills must be library skills (ac2-kind: library)");
    if (this.findRow(fm.name)) throw new HttpError(409, "skill_exists", `A skill named "${fm.name}" already exists`);
    const id = randomUUID();
    this.db.transaction((tx) => {
      tx.insert(skills).values({ id, name: fm.name, kind: "library", agent: null, isDefault: false }).run();
      tx.insert(skillVersions).values({ id: randomUUID(), skillId: id, content, source: "user" }).run();
    });
    return this.get(fm.name);
  }

  /** Restore = a new version with the old content (history stays immutable). */
  restore(name: string, versionId: string): SkillDetail {
    const skill = this.skillRow(name);
    const v = this.versionRows(skill.id).find((r) => r.id === versionId);
    if (!v) throw new HttpError(404, "version_not_found", `Version ${versionId} not found for ${name}`);
    this.insertVersion(skill.id, v.content, "user", null);
    return this.get(name);
  }

  /** Reset to default: the shipped skills/<name>/SKILL.md as a new version. */
  reset(name: string): SkillDetail {
    const skill = this.skillRow(name);
    const file = join(this.skillsDir, name, "SKILL.md");
    if (!skill.isDefault || !existsSync(file)) throw new HttpError(409, "no_default", `${name} has no shipped default`);
    const content = readFileSync(file, "utf8");
    this.validateFor(skill, content);
    this.insertVersion(skill.id, content, "reset", null);
    return this.get(name);
  }

  /* ---------- per-project overrides ---------- */

  overrides(projectId: string): SkillOverride[] {
    return this.list().map((s) => this.override(projectId, s.name));
  }

  override(projectId: string, name: string): SkillOverride {
    const skill = this.skillRow(name);
    const row = this.db
      .select()
      .from(projectSkillOverrides)
      .where(and(eq(projectSkillOverrides.projectId, projectId), eq(projectSkillOverrides.skillId, skill.id)))
      .get();
    if (!row) return { skill: name, versionId: null, versionNumber: null, projectCopy: false };
    const rows = this.versionRows(skill.id);
    const v = rows.find((r) => r.id === row.skillVersionId);
    return {
      skill: name,
      versionId: row.skillVersionId,
      versionNumber: v ? toVersion(v, rows).number : null,
      projectCopy: Boolean(v?.projectId),
    };
  }

  /** Pin a global version for the project. */
  pin(projectId: string, name: string, versionId: string): SkillOverride {
    const skill = this.skillRow(name);
    const v = this.versionRows(skill.id).find((r) => r.id === versionId);
    if (!v || (v.projectId !== null && v.projectId !== projectId)) {
      throw new HttpError(404, "version_not_found", `Version ${versionId} not found for ${name}`);
    }
    this.setOverride(projectId, skill.id, versionId);
    return this.override(projectId, name);
  }

  /** Save the project's own edited copy and pin it. */
  saveProjectCopy(projectId: string, name: string, content: string): SkillOverride {
    const skill = this.skillRow(name);
    this.validateFor(skill, content);
    const id = this.insertVersion(skill.id, content, "user", projectId);
    this.setOverride(projectId, skill.id, id);
    return this.override(projectId, name);
  }

  clearOverride(projectId: string, name: string): SkillOverride {
    const skill = this.skillRow(name);
    this.db
      .delete(projectSkillOverrides)
      .where(and(eq(projectSkillOverrides.projectId, projectId), eq(projectSkillOverrides.skillId, skill.id)))
      .run();
    return this.override(projectId, name);
  }

  /* ---------- import / export ---------- */

  /** Zip of `<name>/SKILL.md` folders with the latest global versions (same format as skills/). */
  exportZip(): Uint8Array {
    const files: Record<string, Uint8Array> = {};
    for (const s of this.list()) files[`${s.name}/SKILL.md`] = strToU8(this.get(s.name).content);
    return zipSync(files, { level: 6 });
  }

  /**
   * Imports a zip in the export format. Existing skills get a new version (source "import")
   * when the content differs; unknown library skills are created; unknown role skills are
   * rejected (every agent has exactly one). Each file is validated on its own.
   */
  importZip(data: Uint8Array): SkillImportResult {
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(data, { filter: (f) => f.name.endsWith("SKILL.md") && !f.name.startsWith("__MACOSX/") });
    } catch {
      throw new HttpError(400, "invalid_zip", "Not a valid zip file");
    }
    const paths = Object.keys(entries).sort();
    if (paths.length > MAX_IMPORT_FILES) throw new HttpError(400, "too_many_files", `At most ${MAX_IMPORT_FILES} skills per import`);

    const result: SkillImportResult = { created: [], updated: [], unchanged: [], errors: [] };
    for (const path of paths) {
      try {
        const content = strFromU8(entries[path]!);
        const { frontmatter } = this.parse(content);
        const folder = path.split("/").at(-2);
        if (folder && folder !== frontmatter.name) throw new HttpError(400, "invalid_skill", `folder "${folder}" does not match name "${frontmatter.name}"`);
        const existing = this.findRow(frontmatter.name);
        if (!existing) {
          this.create(content);
          result.created.push(frontmatter.name);
        } else if (latestGlobal(this.versionRows(existing.id)).content === content) {
          result.unchanged.push(frontmatter.name);
        } else {
          this.validateFor(existing, content);
          this.insertVersion(existing.id, content, "import", null);
          result.updated.push(frontmatter.name);
        }
      } catch (err) {
        result.errors.push({ path, message: err instanceof HttpError || err instanceof Error ? describe(err) : String(err) });
      }
    }
    return result;
  }

  /** Names of library skills (for agent settings validation). */
  libraryNames(): Set<string> {
    return new Set(this.db.select({ name: skills.name }).from(skills).where(eq(skills.kind, "library")).all().map((r) => r.name));
  }

  /* ---------- internals ---------- */

  private parse(content: string) {
    try {
      return parseSkill(content);
    } catch (err) {
      if (err instanceof SkillParseError) throw new HttpError(400, "invalid_skill", err.message, err.issues);
      throw err;
    }
  }

  /** SPEC §6.3 validation, plus: name, kind and role agent must match the existing skill. */
  private validateFor(skill: SkillRow, content: string): void {
    const fm = this.parse(content).frontmatter;
    const problems: string[] = [];
    if (fm.name !== skill.name) problems.push(`name must stay "${skill.name}" (renaming is not supported)`);
    if (fm["ac2-kind"] !== skill.kind) problems.push(`ac2-kind must stay "${skill.kind}"`);
    if (skill.kind === "role" && fm["ac2-agent"] !== skill.agent) problems.push(`ac2-agent must stay "${skill.agent}"`);
    if (problems.length) throw new HttpError(400, "invalid_skill", "invalid frontmatter", problems);
  }

  private insertVersion(skillId: string, content: string, source: SkillVersionSource, projectId: string | null): string {
    const id = randomUUID();
    this.db.insert(skillVersions).values({ id, skillId, content, source, projectId }).run();
    return id;
  }

  private setOverride(projectId: string, skillId: string, versionId: string): void {
    this.db
      .insert(projectSkillOverrides)
      .values({ projectId, skillId, skillVersionId: versionId })
      .onConflictDoUpdate({ target: [projectSkillOverrides.projectId, projectSkillOverrides.skillId], set: { skillVersionId: versionId } })
      .run();
  }

  private findRow(name: string): SkillRow | undefined {
    return this.db.select().from(skills).where(eq(skills.name, name)).get();
  }

  private skillRow(name: string): SkillRow {
    const row = this.findRow(name);
    if (!row) throw new HttpError(404, "skill_not_found", `Skill ${name} not found`);
    return row;
  }

  private versionRows(skillId: string): VersionRow[] {
    return this.db
      .select({
        id: skillVersions.id,
        skillId: skillVersions.skillId,
        content: skillVersions.content,
        source: skillVersions.source,
        projectId: skillVersions.projectId,
        createdAt: skillVersions.createdAt,
        rowid: sql<number>`rowid`,
      })
      .from(skillVersions)
      .where(eq(skillVersions.skillId, skillId))
      .orderBy(sql`rowid`)
      .all();
  }

  private summary(skill: SkillRow, rows: VersionRow[]): SkillSummary {
    const latest = latestGlobal(rows);
    const { content: _content, ...meta } = toVersion(latest, rows);
    let description = "";
    try {
      description = parseSkill(latest.content).frontmatter.description;
    } catch {
      /* shown as empty; the editor surfaces the parse error */
    }
    return { name: skill.name, kind: skill.kind, agent: skill.agent, isDefault: skill.isDefault, description, latest: meta };
  }
}

/** Latest version that is not a project copy. Every skill has at least one (seed/create). */
function latestGlobal(rows: VersionRow[]): VersionRow {
  const globals = rows.filter((r) => r.projectId === null);
  const last = globals.at(-1);
  if (!last) throw new Error("skill has no global version");
  return last;
}

function toVersion(row: VersionRow, all: VersionRow[]): SkillVersion {
  const number = row.projectId === null ? all.filter((r) => r.projectId === null && r.rowid <= row.rowid).length : null;
  return { id: row.id, number, source: row.source, projectId: row.projectId, createdAt: row.createdAt, content: row.content };
}

/** Global version number of a version id (null for project copies or unknown ids). */
export function versionNumberOf(db: Db, versionId: string): number | null {
  const v = db
    .select({ skillId: skillVersions.skillId, projectId: skillVersions.projectId, rowid: sql<number>`rowid` })
    .from(skillVersions)
    .where(eq(skillVersions.id, versionId))
    .get();
  if (!v || v.projectId !== null) return null;
  const r = db
    .select({ n: sql<number>`count(*)` })
    .from(skillVersions)
    .where(and(eq(skillVersions.skillId, v.skillId), isNull(skillVersions.projectId), sql`rowid <= ${v.rowid}`))
    .get();
  return r?.n ?? null;
}

function describe(err: Error): string {
  const details = (err as HttpError).details;
  return Array.isArray(details) && details.length ? `${err.message}: ${details.join("; ")}` : err.message;
}
