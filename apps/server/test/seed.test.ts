import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db/client.js";
import { agentSettings, skills, skillVersions } from "../src/db/schema.js";
import { seedDatabase } from "../src/seed.js";
import { parseSkill, SkillParseError } from "../src/skills/skillFile.js";

const { skillsDir } = loadConfig({});

describe("seedDatabase", () => {
  it("seeds the shipped skills and agent settings once", () => {
    const { db, close } = openDatabase(":memory:");
    try {
      const first = seedDatabase(db, skillsDir);
      expect(first).toEqual({ skillsSeeded: 6, agentsSeeded: 5 });

      const rows = db.select().from(skills).all();
      expect(rows.map((r) => r.name).sort()).toEqual([
        "coder",
        "node-ts-stack",
        "orchestrator",
        "specifier",
        "test-case-writer",
        "tester",
      ]);
      expect(rows.find((r) => r.name === "test-case-writer")).toMatchObject({ kind: "role", agent: "test_writer" });
      expect(rows.find((r) => r.name === "node-ts-stack")).toMatchObject({ kind: "library", agent: null });
      expect(db.select().from(skillVersions).all()).toHaveLength(6);

      const coder = db.select().from(agentSettings).all().find((a) => a.agent === "coder");
      expect(coder?.writePolicyJson?.deny).toContain("tests/**");

      expect(seedDatabase(db, skillsDir)).toEqual({ skillsSeeded: 0, agentsSeeded: 0 });

      // an older database that still grants WebFetch is fixed on the next start
      db.update(agentSettings).set({ allowedToolsJson: ["Read", "WebFetch"] }).where(eq(agentSettings.agent, "specifier")).run();
      seedDatabase(db, skillsDir);
      expect(db.select().from(agentSettings).where(eq(agentSettings.agent, "specifier")).get()?.allowedToolsJson).toEqual(["Read"]);
    } finally {
      close();
    }
  });
});

describe("parseSkill", () => {
  const valid = "---\nname: my-skill\ndescription: Does things\n---\n\n# Body\n";

  it("defaults ac2-kind to library", () => {
    expect(parseSkill(valid).frontmatter["ac2-kind"]).toBe("library");
  });

  it.each([
    ["missing frontmatter", "# no frontmatter"],
    ["non-kebab name", "---\nname: My Skill\ndescription: x\n---\nbody"],
    ["empty body", "---\nname: a\ndescription: x\n---\n   \n"],
    ["role without agent", "---\nname: a\ndescription: x\nac2-kind: role\n---\nbody"],
    ["description too long", `---\nname: a\ndescription: ${"x".repeat(1025)}\n---\nbody`],
  ])("rejects %s", (_label, content) => {
    expect(() => parseSkill(content)).toThrow(SkillParseError);
  });
});
