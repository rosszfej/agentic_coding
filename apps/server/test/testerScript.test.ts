import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestResult, TestResults } from "@ac2/shared";
import { loadConfig } from "../src/config.js";

/**
 * The Tester builds `results.tests` with a script that lives inside skills/tester/SKILL.md.
 * This test extracts that exact script and runs it on real reporter output (fixtures generated
 * with this repo's Vitest and Playwright: pass, fail, skip, no TC id, and a flaky retry), so a
 * broken edit to the skill fails CI.
 */
const fixtures = join(import.meta.dirname, "fixtures");

function scriptFromSkill(): string {
  const skill = readFileSync(join(loadConfig({}).skillsDir, "tester/SKILL.md"), "utf8");
  const m = /cat > \/tmp\/ac2-results\.cjs <<'EOF_SCRIPT'\n([\s\S]*?)\nEOF_SCRIPT\n/.exec(skill);
  if (!m) throw new Error("results script not found in skills/tester/SKILL.md");
  return m[1]!;
}

describe("tester results script (from the skill)", () => {
  let dir: string;
  let tests: TestResult[];
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "ac2-tester-script-"));
    writeFileSync(join(dir, "ac2-results.cjs"), scriptFromSkill());
    const out = execFileSync(process.execPath, [join(dir, "ac2-results.cjs"), join(fixtures, "reporter-unit.json"), join(fixtures, "reporter-e2e.json")], {
      encoding: "utf8",
    });
    tests = JSON.parse(out);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("lists every executed test with id, file, level and status", () => {
    expect(tests).toEqual([
      { id: "TC-001", title: "todos TC-001 adds a todo", file: "tests/unit/todos.test.ts", level: "unit", status: "passed" },
      { id: "TC-002", title: "todos TC-002 rejects a blank title", file: "tests/unit/todos.test.ts", level: "unit", status: "failed" },
      { id: "TC-003", title: "todos TC-003 trims whitespace", file: "tests/unit/todos.test.ts", level: "unit", status: "skipped" },
      { id: "todos helper without an id", title: "todos helper without an id", file: "tests/unit/todos.test.ts", level: "unit", status: "passed" },
      { id: "TC-010", title: "TC-010 shows the list", file: "tests/e2e/filter.spec.ts", level: "e2e", status: "passed" },
      { id: "TC-011", title: "TC-011 filters completed", file: "tests/e2e/filter.spec.ts", level: "e2e", status: "failed" },
      { id: "TC-012", title: "TC-012 clears completed", file: "tests/e2e/filter.spec.ts", level: "e2e", status: "skipped" },
      // passed only on retry → counted as failed (the skill reports flaky tests as bugs)
      { id: "TC-013", title: "TC-013 flaky reload", file: "tests/e2e/filter.spec.ts", level: "e2e", status: "failed" },
    ]);
  });

  it("produces entries the report schema accepts", () => {
    const count = (s: string) => tests.filter((t) => t.status === s).length;
    const results = { passed: count("passed"), failed: count("failed"), skipped: count("skipped"), bugs: [], tests };
    expect(TestResults.parse(results)).toEqual(results);
    expect(results).toMatchObject({ passed: 3, failed: 3, skipped: 2 });
  });

  it("tolerates a missing report (e.g. no e2e suite)", () => {
    const out = execFileSync(process.execPath, [join(dir, "ac2-results.cjs"), join(fixtures, "reporter-unit.json"), "/nonexistent.json"], { encoding: "utf8" });
    expect(JSON.parse(out)).toHaveLength(4);
  });
});
