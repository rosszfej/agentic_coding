import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FileContent, FileList, GitCommit, GitCommitDetail, GitFileDiff, Project, Traceability } from "@ac2/shared";
import { buildTraceability, latestReportPath, parseSpec, parseTestPlan } from "../src/docs/traceability.js";
import { createHarness, reportText, type TestHarness } from "./helpers.js";

const SPEC = `# Spec
## 2. Requirements
### REQ-001 Add todos
Priority: must
- AC-001.1 Given an empty list, when I add "milk", then it is shown.
- AC-001.2 Given a blank title, when I add, then an error is shown.
### ~~REQ-002~~ (removed in v2)
- AC-002.1 old
### REQ-003 — Filter
- AC-003.1 Given done items, when I filter "active", then they are hidden.
## 9. Stack
- AC-999.1 not a criterion of REQ-003
`;
const PLAN = `# Test plan
## Coverage matrix
| AC | Test cases |
|---|---|
| AC-001.1 | TC-001, TC-002 |
| AC-001.2 | TC-003 |
## Test cases
### TC-004 Filter active
Covers: AC-003.1 · Level: e2e · File: tests/e2e/filter.spec.ts
`;

describe("traceability parsing", () => {
  it("parses requirements, removed ones and their criteria", () => {
    const reqs = parseSpec(SPEC);
    expect(reqs.map((r) => [r.id, r.title, r.removed, r.criteria.map((c) => c.id)])).toEqual([
      ["REQ-001", "Add todos", false, ["AC-001.1", "AC-001.2"]],
      ["REQ-002", "(removed in v2)", true, ["AC-002.1"]],
      ["REQ-003", "Filter", false, ["AC-003.1"]],
    ]);
  });

  it("maps ACs to TCs from the matrix and from Covers lines", () => {
    const map = parseTestPlan(PLAN);
    expect([...map.get("AC-001.1")!]).toEqual(["TC-001", "TC-002"]);
    expect([...map.get("AC-003.1")!]).toEqual(["TC-004"]);
  });

  it("derives TC status from the latest report's bugs", () => {
    const t = buildTraceability(SPEC, PLAN, { path: "docs/reports/test-run-2.json", failed: 1, bugs: [{ testId: "TC-002" }, {}] });
    const ac = t.requirements[0]!.criteria[0]!;
    expect(ac.tests).toEqual([
      { id: "TC-001", status: "passed" },
      { id: "TC-002", status: "failed" },
    ]);
    expect(buildTraceability(SPEC, PLAN, null).requirements[0]!.criteria[0]!.tests[0]!.status).toBe("not_run");
    expect(buildTraceability(null, null, null)).toEqual({ requirements: [], report: null, basis: null, docs: { spec: false, testPlan: false } });
  });

  it("uses exact per-test results when the report has them", () => {
    const t = buildTraceability(SPEC, PLAN, {
      path: "docs/reports/test-run-3.json",
      failed: 1,
      bugs: [],
      tests: [
        { id: "TC-001", title: "TC-001 adds (unit)", level: "unit", status: "passed" },
        { id: "TC-001", title: "TC-001 adds (e2e)", level: "e2e", status: "failed" }, // failed wins
        { id: "TC-003", title: "TC-003 blank", level: "unit", status: "skipped" },
        { id: "TC-004", title: "TC-004 filter", level: "e2e", status: "passed" },
      ],
    });
    expect(t.basis).toBe("tests");
    const [r1, , r3] = t.requirements;
    expect(r1!.criteria[0]!.tests).toEqual([
      { id: "TC-001", status: "failed" },
      { id: "TC-002", status: "not_run" }, // planned but not executed
    ]);
    expect(r1!.criteria[1]!.tests).toEqual([{ id: "TC-003", status: "skipped" }]);
    expect(r3!.criteria[0]!.tests).toEqual([{ id: "TC-004", status: "passed" }]);
  });

  it("picks the highest-numbered report", () => {
    expect(latestReportPath(["docs/reports/test-run-2.json", "docs/reports/test-run-10.json", "docs/reports/test-run-9.md"])).toBe(
      "docs/reports/test-run-10.json",
    );
  });
});

describe("observability API", () => {
  let h: TestHarness;
  let p: Project;
  let dir: string;
  const write = (rel: string, content: string) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  };
  const get = async <T>(url: string) => {
    const res = await h.app.inject({ method: "GET", url });
    return { status: res.statusCode, body: res.json<T>() };
  };

  beforeEach(async () => {
    h = await createHarness();
    h.ctx.secrets.update({ anthropicApiKey: "sk-ant-test-key-000000" });
    h.brain.scripts.push(async () => "ok");
    p = (await h.app.inject({ method: "POST", url: "/api/projects", payload: { name: "Obs", idea: "x" } })).json<Project>();
    dir = h.ctx.projects.dirOf(p);
    await h.ctx.orchestrator.idle(p.id);
  });
  afterEach(async () => {
    await h.close();
  });

  it("lists and reads files, refusing traversal", async () => {
    write("src/index.ts", "export const a = 1;\n");
    const list = await get<FileList>(`/api/projects/${p.id}/files`);
    expect(list.body.entries.map((e) => e.path)).toEqual(expect.arrayContaining(["src", "src/index.ts", "docs/IDEA.md"]));
    const file = await get<FileContent>(`/api/projects/${p.id}/file?path=src/index.ts`);
    expect(file.body.content).toBe("export const a = 1;\n");
    expect((await get(`/api/projects/${p.id}/file?path=../../secrets.json`)).status).toBeGreaterThanOrEqual(400);
  });

  it("shows git log, commit files and per-file diffs (git runs through the runtime)", async () => {
    h.runtime.scripts.push(async ({ cwd }) => {
      writeFileSync(join(cwd, "docs/IDEA.md"), "# Idea\n\nchanged\n");
      return reportText("Edited the idea.");
    });
    await h.ctx.runs.run(p.id, { agent: "coder", kind: "build", task: "x" });

    const log = await get<GitCommit[]>(`/api/projects/${p.id}/git/log`);
    expect(log.body.map((c) => `${c.author}: ${c.subject}`)).toEqual(["ac2-coder: [coder] Edited the idea.", "ac2: [ac2] Initialize project"]);
    const detail = await get<GitCommitDetail>(`/api/projects/${p.id}/git/commits/${log.body[0]!.sha}`);
    expect(detail.body.files).toEqual([{ status: "M", path: "docs/IDEA.md" }]);
    const diff = await get<GitFileDiff>(`/api/projects/${p.id}/git/diff?commit=${log.body[0]!.sha}&path=docs/IDEA.md`);
    expect(diff.body).toEqual({ path: "docs/IDEA.md", original: "# Idea\n\nx\n", modified: "# Idea\n\nchanged\n" });
    const first = await get<GitFileDiff>(`/api/projects/${p.id}/git/diff?commit=${log.body[1]!.sha}&path=docs/IDEA.md`);
    expect(first.body.original).toBe(""); // root commit: file was added

    expect((await get(`/api/projects/${p.id}/git/commits/--help`)).status).toBe(400);
    expect((await get(`/api/projects/${p.id}/git/diff?commit=${log.body[0]!.sha}&path=../x`)).status).toBe(400);
  });

  it("builds traceability from the project docs and latest report", async () => {
    write("docs/SPEC.md", SPEC);
    write("docs/TEST_PLAN.md", PLAN);
    write("docs/reports/test-run-1.json", JSON.stringify({ passed: 3, failed: 1, skipped: 0, bugs: [{ id: "BUG-1", testId: "TC-003", severity: "major", title: "t", steps: "s", expected: "e", actual: "a" }] }));
    const t = await get<Traceability>(`/api/projects/${p.id}/traceability`);
    expect(t.body.report).toBe("docs/reports/test-run-1.json");
    expect(t.body.requirements[0]!.criteria[1]!.tests).toEqual([{ id: "TC-003", status: "failed" }]);
  });

  it("starts the preview only when a dev script exists, detached in its own process group", async () => {
    const none = await h.app.inject({ method: "POST", url: `/api/projects/${p.id}/preview/start` });
    expect(none.statusCode).toBe(409);
    write("package.json", JSON.stringify({ scripts: { dev: "vite" } }));
    const res = await h.app.inject({ method: "POST", url: `/api/projects/${p.id}/preview/start` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ urls: { dev: "http://127.0.0.1:49152", start: "http://127.0.0.1:49153" } });
    expect(h.runtime.detached[0]!.slice(0, 2)).toEqual(["setsid", "sh"]);
  });

  it("runs the preview in its own container, so the workspace ports stay free for agents and tests", async () => {
    write("package.json", JSON.stringify({ scripts: { dev: "vite" } }));
    h.runtime.roles.length = 0;
    await h.app.inject({ method: "POST", url: `/api/projects/${p.id}/preview/start` });
    await h.app.inject({ method: "GET", url: `/api/projects/${p.id}/preview` });
    await h.app.inject({ method: "POST", url: `/api/projects/${p.id}/preview/stop` });
    expect(h.runtime.roles.length).toBeGreaterThan(3);
    expect(new Set(h.runtime.roles)).toEqual(new Set(["preview"]));
  });
});
