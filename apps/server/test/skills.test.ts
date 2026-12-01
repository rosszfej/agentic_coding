import { readFileSync } from "node:fs";
import { join } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentSettings, Project, Run, SkillDetail, SkillImportResult, SkillOverride, SkillSummary } from "@ac2/shared";
import { createHarness, reportText, type TestHarness } from "./helpers.js";

const LIB = (name: string, body = "# Body\n\nUse it.\n") =>
  `---\nname: ${name}\ndescription: A test library skill\nac2-kind: library\n---\n\n${body}`;

describe("skills, agents and overrides API", () => {
  let h: TestHarness;
  let coderV1: string;

  beforeEach(async () => {
    h = await createHarness();
    h.ctx.secrets.update({ anthropicApiKey: "sk-ant-test-key-000000" });
    coderV1 = (await call<SkillDetail>("GET", "/api/skills/coder")).body.content;
  });
  afterEach(async () => {
    await h.close();
  });

  async function call<T>(method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: unknown) {
    const res = await h.app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}) });
    return { status: res.statusCode, body: res.json<T>() };
  }
  const editedCoder = (marker: string) => coderV1.replace("# Coder", `# Coder\n\n${marker}`);
  async function newProject(): Promise<Project> {
    h.brain.scripts.push(async () => "ok");
    const p = (await call<Project>("POST", "/api/projects", { name: `P${Math.random()}`, idea: "x" })).body;
    await h.ctx.orchestrator.idle(p.id);
    return p;
  }
  /** Runs the coder and returns the role-skill body it received + the run. */
  async function runCoder(p: Project): Promise<{ body: string; run: Run }> {
    let body = "";
    h.runtime.scripts.push(async ({ request }) => ((body = request.roleSkill.body), reportText()));
    const { run } = await h.ctx.runs.run(p.id, { agent: "coder", kind: "build", task: "x" });
    return { body, run };
  }

  it("lists the seeded skills with version 1", async () => {
    const { body } = await call<SkillSummary[]>("GET", "/api/skills");
    expect(body.map((s) => `${s.kind}:${s.name}`)).toEqual([
      "library:node-ts-stack",
      "role:coder",
      "role:orchestrator",
      "role:specifier",
      "role:test-case-writer",
      "role:tester",
    ]);
    expect(body.every((s) => s.latest.number === 1 && s.latest.source === "seed" && s.isDefault)).toBe(true);
  });

  it("edit → new run uses the new version; restore → next run uses the old text again (AC5)", async () => {
    const p = await newProject();
    const saved = await call<SkillDetail>("PUT", "/api/skills/coder", { content: editedCoder("ALWAYS WRITE DOCS.") });
    expect(saved.status).toBe(200);
    expect(saved.body.latest).toMatchObject({ number: 2, source: "user" });

    const second = await runCoder(p);
    expect(second.body).toContain("ALWAYS WRITE DOCS.");
    expect(second.run.skillVersion).toBe(2);

    const v1 = saved.body.versions.find((v) => v.number === 1)!;
    const restored = await call<SkillDetail>("POST", "/api/skills/coder/restore", { versionId: v1.id });
    expect(restored.body.latest.number).toBe(3);
    expect(restored.body.content).toBe(coderV1);
    expect(restored.body.versions.map((v) => v.number)).toEqual([3, 2, 1]); // history is immutable

    const third = await runCoder(p);
    expect(third.body).not.toContain("ALWAYS WRITE DOCS.");
    expect(third.run.skillVersion).toBe(3);
    const runs = (await call<Run[]>("GET", `/api/projects/${p.id}/runs`)).body;
    expect(runs.map((r) => r.skillVersion)).toEqual([3, 2]);
  });

  it.each([
    ["renaming", (c: string) => c.replace("name: coder", "name: coder-2"), /name must stay/],
    ["changing the kind", (c: string) => c.replace("ac2-kind: role", "ac2-kind: library"), /ac2-kind must stay/],
    ["changing the agent", (c: string) => c.replace("ac2-agent: coder", "ac2-agent: tester"), /ac2-agent must stay/],
    ["an empty body", (c: string) => c.slice(0, c.indexOf("# Coder")), /body must not be empty/],
    ["broken YAML", (c: string) => c.replace("description:", "description: [unclosed"), /not valid YAML/],
    ["a long description", (c: string) => c.replace(/description: .*/, `description: ${"x".repeat(1025)}`), /description/],
  ])("rejects saving with %s", async (_label, mutate, message) => {
    const res = await h.app.inject({ method: "PUT", url: "/api/skills/coder", payload: { content: mutate(coderV1) } });
    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(res.json())).toMatch(message);
    expect((await call<SkillDetail>("GET", "/api/skills/coder")).body.latest.number).toBe(1);
  });

  it("resets a skill to the shipped default as a new version", async () => {
    await call("PUT", "/api/skills/tester", { content: readFileSync(join(h.ctx.config.skillsDir, "tester/SKILL.md"), "utf8") + "\nextra\n" });
    const reset = await call<SkillDetail>("POST", "/api/skills/tester/reset");
    expect(reset.body.latest).toMatchObject({ number: 3, source: "reset" });
    expect(reset.body.content).toBe(readFileSync(join(h.ctx.config.skillsDir, "tester/SKILL.md"), "utf8"));
  });

  it("creates library skills only, with unique names", async () => {
    expect((await call("POST", "/api/skills", { content: LIB("react-a11y") })).status).toBe(201);
    expect((await call("POST", "/api/skills", { content: LIB("react-a11y") })).status).toBe(409);
    const role = "---\nname: designer\ndescription: x\nac2-kind: role\nac2-agent: coder\n---\nbody";
    expect((await call("POST", "/api/skills", { content: role })).status).toBe(400);
    expect((await call("POST", "/api/skills/react-a11y/reset")).status).toBe(409); // not shipped
  });

  it("exports all skills as folders and imports a changed zip", async () => {
    const res = await h.app.inject({ method: "GET", url: "/api/skills/export" });
    expect(res.headers["content-type"]).toBe("application/zip");
    const files = unzipSync(new Uint8Array(res.rawPayload));
    expect(Object.keys(files).sort()).toEqual([
      "coder/SKILL.md", "node-ts-stack/SKILL.md", "orchestrator/SKILL.md", "specifier/SKILL.md", "test-case-writer/SKILL.md", "tester/SKILL.md",
    ]);

    files["coder/SKILL.md"] = strToU8(editedCoder("IMPORTED."));
    files["react-a11y/SKILL.md"] = strToU8(LIB("react-a11y"));
    files["designer/SKILL.md"] = strToU8("---\nname: designer\ndescription: x\nac2-kind: role\nac2-agent: coder\n---\nbody");
    files["wrongdir/SKILL.md"] = strToU8(LIB("other-name"));
    const imp = await h.app.inject({ method: "POST", url: "/api/skills/import", headers: { "content-type": "application/zip" }, payload: Buffer.from(zipSync(files)) });
    const result = imp.json<SkillImportResult>();
    expect(result.created).toEqual(["react-a11y"]);
    expect(result.updated).toEqual(["coder"]);
    expect(result.unchanged).toHaveLength(5);
    expect(result.errors.map((e) => e.path)).toEqual(["designer/SKILL.md", "wrongdir/SKILL.md"]);
    expect((await call<SkillDetail>("GET", "/api/skills/coder")).body.latest).toMatchObject({ number: 2, source: "import" });
    expect(strFromU8(files["coder/SKILL.md"]!)).toContain("IMPORTED.");

    const notZip = await h.app.inject({ method: "POST", url: "/api/skills/import", headers: { "content-type": "application/zip" }, payload: Buffer.from("nope") });
    expect(notZip.statusCode).toBe(400);
  });

  it("per-project override: pin an old version or keep a project copy; others are unaffected", async () => {
    const a = await newProject();
    const b = await newProject();
    const v1 = (await call<SkillDetail>("GET", "/api/skills/coder")).body.versions[0]!;
    await call("PUT", "/api/skills/coder", { content: editedCoder("GLOBAL V2.") });

    const pinned = await call<SkillOverride>("PUT", `/api/projects/${a.id}/skills/coder`, { versionId: v1.id });
    expect(pinned.body).toEqual({ skill: "coder", versionId: v1.id, versionNumber: 1, projectCopy: false });
    expect((await runCoder(a)).body).not.toContain("GLOBAL V2.");
    expect((await runCoder(b)).body).toContain("GLOBAL V2.");

    const copy = await call<SkillOverride>("PUT", `/api/projects/${a.id}/skills/coder`, { content: editedCoder("ONLY FOR A.") });
    expect(copy.body).toMatchObject({ projectCopy: true, versionNumber: null });
    const runA = await runCoder(a);
    expect(runA.body).toContain("ONLY FOR A.");
    expect(runA.run.skillVersion).toBeNull();
    // the copy never becomes the global latest
    expect((await call<SkillDetail>("GET", "/api/skills/coder")).body.latest.number).toBe(2);
    expect((await runCoder(b)).body).toContain("GLOBAL V2.");

    const cleared = await call<SkillOverride>("DELETE", `/api/projects/${a.id}/skills/coder`);
    expect(cleared.body.versionId).toBeNull();
    expect((await runCoder(a)).body).toContain("GLOBAL V2.");

    // a project copy cannot be pinned by another project
    expect((await call("PUT", `/api/projects/${b.id}/skills/coder`, { versionId: copy.body.versionId })).status).toBe(404);
    // deleting a project with a project copy works (cascade)
    await call("PUT", `/api/projects/${a.id}/skills/coder`, { content: editedCoder("COPY AGAIN.") });
    expect((await h.app.inject({ method: "DELETE", url: `/api/projects/${a.id}` })).statusCode).toBe(204);
  });

  it("edits agent settings with validation; runs use them", async () => {
    const list = (await call<AgentSettings[]>("GET", "/api/agents")).body;
    expect(list.map((a) => a.agent)).toEqual(["orchestrator", "specifier", "test_writer", "coder", "tester"]);
    const coder = list.find((a) => a.agent === "coder")!;
    const { agent: _a, ...base } = coder;

    const bad = [
      { ...base, allowedTools: [...base.allowedTools, "WebFetch"] },
      { ...base, librarySkills: ["does-not-exist"] },
      { ...base, writePolicy: null },
      { ...base, timeoutS: null },
    ];
    for (const body of bad) expect((await call("PUT", "/api/agents/coder", body)).status).toBe(400);
    const orch = list.find((a) => a.agent === "orchestrator")!;
    expect((await call("PUT", "/api/agents/orchestrator", { ...orch, agent: undefined, allowedTools: ["Bash"] })).status).toBe(400);

    const ok = await call<AgentSettings>("PUT", "/api/agents/coder", { ...base, model: "claude-opus-5-5", maxTurns: 99, writePolicy: { allow: ["src/**"], deny: [] } });
    expect(ok.body).toMatchObject({ model: "claude-opus-5-5", maxTurns: 99 });

    const p = await newProject();
    let request: { model: string; maxTurns: number; writePolicy: unknown } | undefined;
    h.runtime.scripts.push(async ({ request: r }) => ((request = r), reportText()));
    await h.ctx.runs.run(p.id, { agent: "coder", kind: "build", task: "x" });
    expect(request).toMatchObject({ model: "claude-opus-5-5", maxTurns: 99, writePolicy: { allow: ["src/**"], deny: [] } });
  });
});
