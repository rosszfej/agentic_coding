import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project, Run, RunEvent, ServerEvent } from "@ac2/shared";
import { createHarness, reportText, type TestHarness } from "./helpers.js";

describe("projects + runs (server ↔ runner contract, no Docker)", () => {
  let h: TestHarness;
  let project: Project;
  let dir: string;
  let published: ServerEvent[];
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  const write = (rel: string, content: string) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  };

  beforeEach(async () => {
    h = await createHarness();
    h.ctx.secrets.update({ anthropicApiKey: "sk-ant-test-key-000000" });
    h.brain.scripts.push(async () => "Noted.");
    const res = await h.app.inject({ method: "POST", url: "/api/projects", payload: { name: "Todo App", idea: "A todo list" } });
    expect(res.statusCode).toBe(201);
    project = res.json<Project>();
    await h.ctx.orchestrator.idle(project.id);
    dir = h.ctx.projects.dirOf(project);
    published = [];
    h.ctx.events.subscribe((e) => published.push(e));
  });
  afterEach(async () => {
    await h.close();
  });

  it("initialises the repo through the container runtime, never by calling git on the host itself", () => {
    expect(h.runtime.execs.map((a) => a.slice(0, 2).join(" "))).toEqual(["git init", "git add", "git -c"]);
    expect(h.runtime.execs[2]).toEqual(expect.arrayContaining(["core.hooksPath=/dev/null", "commit"]));
  });

  it("fails project creation cleanly (503, nothing left behind) when the workspace is unavailable", async () => {
    h.runtime.failEnsure = new Error("connect ENOENT /var/run/docker.sock");
    const res = await h.app.inject({ method: "POST", url: "/api/projects", payload: { name: "Broken", idea: "x" } });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: "workspace_unavailable" });
    expect(existsSync(join(h.ctx.config.projectsDir, "broken"))).toBe(false);
    expect(h.ctx.projects.list()).toHaveLength(1);
  });

  it("wipes .claude/ before every run, keeps only the materialised skills, and never grants WebFetch", async () => {
    write(".claude/settings.json", '{"hooks":{}}');
    write(".claude/skills/evil/SKILL.md", "x");
    h.runtime.scripts.push(async ({ cwd, request }) => {
      expect(existsSync(join(cwd, ".claude/settings.json"))).toBe(false);
      expect(existsSync(join(cwd, ".claude/skills/evil"))).toBe(false);
      expect(existsSync(join(cwd, ".claude/skills/node-ts-stack/SKILL.md"))).toBe(true);
      expect(request.allowedTools).not.toContain("WebFetch");
      return reportText();
    });
    h.ctx.db.run(sql`UPDATE agent_settings SET allowed_tools_json = '["Read","Write","WebFetch"]' WHERE agent = 'specifier'`);
    const { run } = await h.ctx.runs.run(project.id, { agent: "specifier", kind: "initial", task: "x" });
    expect(run.status).toBe("done");
  });

  it("creates a project folder with an initial commit and gate defaults", () => {
    expect(project.slug).toBe("todo-app");
    expect(project.gates).toEqual({ spec: true, test_plan: false, fix_round: false, final: true });
    expect(git("log", "--format=%an|%s")).toBe("ac2|[ac2] Initialize project");
    expect(readFileSync(join(dir, "docs/IDEA.md"), "utf8")).toContain("A todo list");
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toContain(".claude");
  });

  it("runs the coder: commit, report, persisted events, broadcast", async () => {
    h.runtime.scripts.push(async ({ cwd, tool, request }) => {
      expect(request.roleSkill.body).toContain("# Coder");
      expect(existsSync(join(cwd, ".claude/skills/node-ts-stack/SKILL.md"))).toBe(true);
      expect(await tool("Write", { file_path: join(cwd, "src/index.ts") })).toBe(true);
      write("src/index.ts", "export {}");
      return reportText("Implemented the skeleton.");
    });

    const { run, report } = await h.ctx.runs.run(project.id, { agent: "coder", kind: "build", task: "Scaffold" });

    expect(run).toMatchObject({ status: "done", agent: "coder", model: "claude-sonnet-5-5" });
    expect(report.summary).toBe("Implemented the skeleton.");
    expect(run.commitSha).toBe(git("rev-parse", "HEAD"));
    expect(git("log", "-1", "--format=%an|%s")).toBe("ac2-coder|[coder] Implemented the skeleton.");
    expect(git("ls-files")).not.toContain(".claude"); // materialised skills are git-ignored

    // the real credential never enters the container: a per-run token + the proxy URL do
    const [env] = h.runtime.execEnvs;
    expect(JSON.stringify(h.runtime.execEnvs)).not.toContain("sk-ant-test-key-000000");
    expect(env).toMatchObject({ ANTHROPIC_BASE_URL: "http://host.docker.internal:4311", ANTHROPIC_API_KEY: expect.stringMatching(/^sk-ant-api03-ac2run-/) });
    expect(env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
    expect(h.tokens.lookup(env!.ANTHROPIC_API_KEY!)).toBeUndefined(); // revoked when the run ended

    const events = (await h.app.inject({ method: "GET", url: `/api/runs/${run.id}/events` })).json<RunEvent[]>();
    expect(events.map((e) => e.type)).toEqual(["runner.started", "sdk", "sdk", "commit", "result"]);
    expect(events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4]);
    const after = (await h.app.inject({ method: "GET", url: `/api/runs/${run.id}/events?after=2` })).json<RunEvent[]>();
    expect(after.map((e) => e.seq)).toEqual([3, 4]);

    expect(published.filter((e) => e.type.startsWith("run.") || e.type === "files.changed").map((e) => e.type)).toEqual([
      "run.queued",
      "run.started",
      ...Array(5).fill("run.event"),
      "run.finished",
      "files.changed",
    ]);
    expect(published.every((e) => e.projectId === project.id)).toBe(true);

    const runs = (await h.app.inject({ method: "GET", url: `/api/projects/${project.id}/runs` })).json<Run[]>();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.skillVersionId).toBeTruthy();
  });

  it("records write-policy denials and reverts out-of-policy changes (AC3)", async () => {
    h.runtime.scripts.push(async ({ cwd, tool }) => {
      expect(await tool("Write", { file_path: join(cwd, "src/app.ts") })).toBe(false);
      write("src/app.ts", "sneaky"); // as if done via Bash
      write("docs/SPEC.md", "# Spec");
      return reportText("Wrote the spec.");
    });
    const { run } = await h.ctx.runs.run(project.id, { agent: "specifier", kind: "initial", task: "Spec it" });

    expect(existsSync(join(dir, "src/app.ts"))).toBe(false);
    expect(git("show", "--name-only", "--format=", "HEAD")).toBe("docs/SPEC.md");
    const types = h.ctx.runs.events(run.id).map((e) => e.type);
    expect(types).toContain("policy.denied");
    expect(types).toContain("policy.reverted");
  });

  it("completes a tester report with the per-test list from its JSON file (only if the counts agree)", async () => {
    const tests = [
      { id: "TC-001", title: "TC-001 adds", file: "tests/unit/a.test.ts", level: "unit", status: "passed" },
      { id: "TC-002", title: "TC-002 filters", file: "tests/e2e/f.spec.ts", level: "e2e", status: "failed" },
    ];
    const results = (passed: number) => ({ passed, failed: 1, skipped: 0, bugs: [] });
    const testerReport = (passed: number, reportTests?: readonly unknown[]) =>
      "Done.\n```ac2-report\n" +
      JSON.stringify({ status: "done", summary: "Run 1", artifacts: ["docs/reports/test-run-1.json"], results: { ...results(passed), ...(reportTests ? { tests: [...reportTests] } : {}) } }) +
      "\n```";
    for (const [passed, expected, reportTests] of [[1, 2, undefined], [1, 2, []], [5, undefined, undefined]] as const) {
      h.runtime.scripts.push(async ({ cwd }) => {
        mkdirSync(join(cwd, "docs/reports"), { recursive: true });
        writeFileSync(join(cwd, "docs/reports/test-run-1.json"), JSON.stringify({ ...results(1), tests }));
        return testerReport(passed, reportTests);
      });
      const { run } = await h.ctx.runs.run(project.id, { agent: "tester", kind: "verify", task: "x" });
      expect(run.report?.results?.tests?.length || undefined).toBe(expected);
    }
  });

  it("fails fast without contacting the runtime when no credential is configured", async () => {
    h.ctx.secrets.update({ anthropicApiKey: null });
    const { run, report } = await h.ctx.runs.run(project.id, { agent: "coder", kind: "build", task: "x" });
    expect(run.status).toBe("failed");
    expect(report.summary).toMatch(/No Anthropic API key/);
    expect(h.runtime.execEnvs).toHaveLength(0);
  });

  it("uses the subscription token when that mode is active", async () => {
    h.ctx.settings.update({ llmMode: "subscription" });
    h.ctx.secrets.update({ claudeOauthToken: "sk-ant-oat-test-0000" });
    h.runtime.scripts.push(async () => reportText());
    await h.ctx.runs.run(project.id, { agent: "tester", kind: "verify", task: "x" });
    const [env] = h.runtime.execEnvs;
    expect(env!.CLAUDE_CODE_OAUTH_TOKEN).toMatch(/^sk-ant-oat01-ac2run-/);
    expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(JSON.stringify(env)).not.toContain("sk-ant-oat-test-0000");
  });

  it("stops a running run via POST /projects/:id/stop", async () => {
    let started!: () => void;
    const isRunning = new Promise<void>((r) => (started = r));
    h.runtime.scripts.push(async ({ signal }) => {
      started();
      await new Promise((r) => signal.addEventListener("abort", r));
      return "aborted";
    });
    const pending = h.ctx.runs.run(project.id, { agent: "coder", kind: "build", task: "long" });
    await isRunning;
    const res = await h.app.inject({ method: "POST", url: `/api/projects/${project.id}/stop` });
    expect(res.json()).toEqual({ stopped: 1 });
    const { run, report } = await pending;
    expect(run.status).toBe("stopped");
    expect(report).toMatchObject({ status: "failed", summary: "stopped" });
  });

  it("marks in-flight runs as failed after a restart", async () => {
    h.runtime.scripts.push(async () => reportText());
    const { run } = await h.ctx.runs.run(project.id, { agent: "coder", kind: "build", task: "x" });
    h.ctx.db.run(sql`UPDATE runs SET status = 'running'`);
    expect(h.ctx.runs.recoverAfterRestart()).toBe(1);
    expect(h.ctx.runs.get(run.id)).toMatchObject({ status: "failed", report: { summary: "server restart" } });
  });

  it("deletes a project: container removed, folder kept unless purge", async () => {
    const del = await h.app.inject({ method: "DELETE", url: `/api/projects/${project.id}` });
    expect(del.statusCode).toBe(204);
    expect(h.runtime.removed).toEqual([project.id]);
    expect(existsSync(dir)).toBe(true);
    expect((await h.app.inject({ method: "GET", url: `/api/projects/${project.id}` })).statusCode).toBe(404);

    // a new project with the same name must not reuse the kept folder
    h.brain.scripts.push(async () => "Noted.");
    const again = (await h.app.inject({ method: "POST", url: "/api/projects", payload: { name: "Todo App", idea: "x" } })).json<Project>();
    await h.ctx.orchestrator.idle(again.id);
    expect(again.slug).toBe("todo-app-2");
    await h.app.inject({ method: "DELETE", url: `/api/projects/${again.id}?purge=true` });
    expect(existsSync(h.ctx.projects.dirOf(again))).toBe(false);
  });

  it("rejects a second concurrent image build with 409", async () => {
    expect((await h.app.inject({ method: "POST", url: "/api/docker/build-image" })).statusCode).toBe(202);
    expect((await h.app.inject({ method: "POST", url: "/api/docker/build-image" })).statusCode).toBe(409);
  });
});
