import { and, eq, isNull, sql } from "drizzle-orm";
import type { AgentId } from "@ac2/shared";
import type { Db } from "../db/client.js";
import { projectSkillOverrides, skills, skillVersions } from "../db/schema.js";
import { parseSkill } from "./skillFile.js";

export interface ResolvedSkill {
  name: string;
  versionId: string;
  /** Full SKILL.md (frontmatter + body). */
  content: string;
  body: string;
}

/**
 * Picks the skill version a run uses (SPEC §6.3): the project's pinned/overridden
 * version if any, otherwise the latest global version.
 */
export class SkillResolver {
  constructor(private readonly db: Db) {}

  roleSkill(projectId: string, agent: AgentId): ResolvedSkill {
    const skill = this.db
      .select()
      .from(skills)
      .where(and(eq(skills.kind, "role"), eq(skills.agent, agent)))
      .get();
    if (!skill) throw new Error(`no role skill for agent ${agent}`);
    return this.resolve(projectId, skill.id, skill.name);
  }

  librarySkill(projectId: string, name: string): ResolvedSkill {
    const skill = this.db.select().from(skills).where(eq(skills.name, name)).get();
    if (!skill) throw new Error(`library skill ${name} not found`);
    return this.resolve(projectId, skill.id, skill.name);
  }

  private resolve(projectId: string, skillId: string, name: string): ResolvedSkill {
    const override = this.db
      .select({ versionId: projectSkillOverrides.skillVersionId })
      .from(projectSkillOverrides)
      .where(and(eq(projectSkillOverrides.projectId, projectId), eq(projectSkillOverrides.skillId, skillId)))
      .get();
    const version = override
      ? this.db.select().from(skillVersions).where(eq(skillVersions.id, override.versionId)).get()
      : this.db
          .select()
          .from(skillVersions)
          // latest global version: project copies are only used through an override
          .where(and(eq(skillVersions.skillId, skillId), isNull(skillVersions.projectId)))
          .orderBy(sql`rowid desc`)
          .limit(1)
          .get();
    if (!version) throw new Error(`skill ${name} has no versions`);
    return { name, versionId: version.id, content: version.content, body: parseSkill(version.content).body.trim() };
  }
}
