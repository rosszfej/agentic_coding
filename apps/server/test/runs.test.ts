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

    // exactly one credential env var reaches the container
    expect(h.runtime.execEnvs).toEqual([{ ANTHROPIC_API_KEY: "sk-ant-test-key-000000" }]);

    const events = (await h.app.inject({ method: "GET", url: `/api/runs/${run.id}/events` })).json<RunEvent[]>();
    expect(events.map((e) => e.type)).toEqual(["runner.started", "sdk", "sdk", "commit", "result"]);
    expect(events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4]);
    const after = (await h.app.inject({ method: "GET", url: `/api/runs/${run.id}/events?after=2` })).json<RunEvent[]>();
    expect(after.map((e) => e.seq)).toEqual([3, 4]);

    expect(published.filter((e) => e.type.startsWith("run.") || e.type === "files.changed").map((e) => e.type)).toEqual([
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
    expect(h.runtime.execEnvs).toEqual([{ CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat-test-0000" }]);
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
