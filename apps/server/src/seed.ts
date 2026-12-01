import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { AGENT_IDS } from "@ac2/shared";
import { DEFAULT_AGENT_SETTINGS } from "./agents/defaults.js";
import type { Db } from "./db/client.js";
import { agentSettings, skills, skillVersions } from "./db/schema.js";
import { parseSkill } from "./skills/skillFile.js";

export interface SeedResult {
  skillsSeeded: number;
  agentsSeeded: number;
}

/**
 * First-start seeding (SPEC §6.3). Idempotent:
 * - skills are seeded only when the skills table is empty (after that the DB is the source of truth);
 * - agent settings rows are inserted only for agents that have none.
 */
export function seedDatabase(db: Db, skillsDir: string, log?: FastifyBaseLogger): SeedResult {
  return db.transaction((tx) => {
    let skillsSeeded = 0;
    const hasSkills = tx.select({ id: skills.id }).from(skills).limit(1).get() !== undefined;
    if (!hasSkills) {
      for (const { content, dir } of readSkillDir(skillsDir)) {
        const { frontmatter } = parseSkill(content); // a broken shipped skill is a bug: fail loudly
        if (frontmatter.name !== dir) {
          throw new Error(`skills/${dir}/SKILL.md declares name "${frontmatter.name}", expected "${dir}"`);
        }
        const skillId = randomUUID();
        tx.insert(skills)
          .values({
            id: skillId,
            name: frontmatter.name,
            kind: frontmatter["ac2-kind"],
            agent: frontmatter["ac2-agent"] ?? null,
            isDefault: true,
          })
          .run();
        tx.insert(skillVersions).values({ id: randomUUID(), skillId, content, source: "seed" }).run();
        skillsSeeded++;
      }
    }

    let agentsSeeded = 0;
    for (const agent of AGENT_IDS) {
      const d = DEFAULT_AGENT_SETTINGS[agent];
      const res = tx
        .insert(agentSettings)
        .values({
          agent,
          model: d.model,
          maxTurns: d.maxTurns,
          timeoutS: d.timeoutS,
          allowedToolsJson: d.allowedTools,
          librarySkillsJson: d.librarySkills,
          writePolicyJson: d.writePolicy,
        })
        .onConflictDoNothing()
        .run();
      agentsSeeded += res.changes;
    }

    // Data fix for databases seeded before SPEC 0.2: no agent may keep WebFetch.
    for (const row of tx.select().from(agentSettings).all()) {
      if (row.allowedToolsJson.includes("WebFetch")) {
        tx.update(agentSettings)
          .set({ allowedToolsJson: row.allowedToolsJson.filter((t) => t !== "WebFetch") })
          .where(eq(agentSettings.agent, row.agent))
          .run();
      }
    }

    if (skillsSeeded || agentsSeeded) log?.info({ skillsSeeded, agentsSeeded }, "seeded database");
    return { skillsSeeded, agentsSeeded };
  });
}

/** Reads `<dir>/<name>/SKILL.md` for every sub-folder. */
export function readSkillDir(skillsDir: string): { dir: string; content: string }[] {
  if (!existsSync(skillsDir)) throw new Error(`default skills directory not found: ${skillsDir}`);
  return readdirSync(skillsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(skillsDir, e.name, "SKILL.md")))
    .map((e) => ({ dir: e.name, content: readFileSync(join(skillsDir, e.name, "SKILL.md"), "utf8") }))
    .sort((a, b) => a.dir.localeCompare(b.dir));
}
