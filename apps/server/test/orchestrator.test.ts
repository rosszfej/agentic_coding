import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Approval, ChatMessage, Project, ServerEvent } from "@ac2/shared";
import { approvals } from "../src/db/schema.js";
import { findScopeConflict } from "../src/orchestrator/ac2Tools.js";
import { createHarness, reportText, type TestHarness } from "./helpers.js";

/** Waits until `predicate` holds (polling); the orchestrator works asynchronously. */
async function until(predicate: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > end) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("orchestrator", () => {
  let h: TestHarness;
  let published: ServerEvent[];

  beforeEach(async () => {
    h = await createHarness();
    h.ctx.secrets.update({ anthropicApiKey: "sk-ant-test-key-000000" });
    published = [];
    h.ctx.events.subscribe((e) => published.push(e));
  });
  afterEach(async () => {
    await h.close();
  });

  const createProject = async (body: Record<string, unknown> = {}) => {
    const res = await h.app.inject({ method: "POST", url: "/api/projects", payload: { name: "Todo", idea: "A todo list app", ...body } });
    expect(res.statusCode).toBe(201);
    return res.json<Project>();
  };
  const messages = async (id: string) => (await h.app.inject({ method: "GET", url: `/api/projects/${id}/messages` })).json<ChatMessage[]>();
  const writeAt = (dir: string, rel: string, content = "x") => {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };

  it("starts a turn from the idea with skill + state header, ac2 tools only, and streams the answer", async () => {
    h.brain.scripts.push(async () => "Got it. Writing the spec now.");
    const p = await createProject();
    await h.ctx.orchestrator.idle(p.id);

    const [call] = h.brain.calls;
    expect(call!.prompt).toBe("A todo list app");
    expect(call!.options.tools).toEqual([]);
    expect(call!.options.allowedTools).toEqual(expect.arrayContaining(["mcp__ac2__delegate", "mcp__ac2__request_approval"]));
    expect(call!.options.allowedTools!.every((t) => t.startsWith("mcp__ac2__"))).toBe(true);
    expect(call!.options.systemPrompt).toContain("# Orchestrator");
    expect(call!.options.systemPrompt).toContain("Fix rounds: 0 used of 5");
    expect(call!.options.resume).toBeUndefined();
    expect(call!.options.env).toMatchObject({ ANTHROPIC_API_KEY: "sk-ant-test-key-000000" });
    expect(call!.options.env!.CLAUDE_CONFIG_DIR).toContain(h.dataDir);

    expect((await messages(p.id)).map((m) => [m.role, m.content])).toEqual([
      ["user", "A todo list app"],
      ["assistant", "Got it. Writing the spec now."],
    ]);
    const deltas = published.filter((e) => e.type === "chat.delta").map((e) => (e.payload as { text: string }).text);
    expect(deltas.join("")).toBe("Got it. Writing the spec now.");

    // the session id is stored and resumed on the next message
    h.brain.scripts.push(async () => "ok");
    await h.app.inject({ method: "POST", url: `/api/projects/${p.id}/messages`, payload: { text: "Make it blue" } });
    await h.ctx.orchestrator.idle(p.id);
    expect(h.brain.calls[1]!.options.resume).toBe(`session-${p.id}`);
  });

  it("drives specifier → spec gate (user approves) → coder, with phases and run results", async () => {
    let approval: unknown;
    h.runtime.scripts.push(async ({ cwd }) => (writeAt(cwd, "docs/SPEC.md", "# Spec"), reportText("Spec with 3 requirements.")));
    h.runtime.scripts.push(async ({ cwd }) => (writeAt(cwd, "src/index.ts"), reportText("Implemented.")));
    h.brain.scripts.push(async ({ callTool }) => {
      await callTool("set_phase", { phase: "specifying" });
      const spec = await callTool("delegate", { agent: "specifier", kind: "initial", task: "Write the spec" });
      expect(spec.report.summary).toBe("Spec with 3 requirements.");
      approval = await callTool("request_approval", { gate: "spec", summary: "3 requirements", files: ["docs/SPEC.md"] });
      await callTool("set_phase", { phase: "building" });
      await callTool("delegate", { agent: "coder", kind: "build", task: "Build it" });
      return "Built.";
    });
    const project = await createProject();

    await until(() => h.ctx.gates.list(project.id).some((a) => a.status === "pending"));
    const status = (await h.app.inject({ method: "GET", url: `/api/projects/${project.id}/status` })).json();
    expect(status).toMatchObject({ orchestratorBusy: true, pendingApprovalIds: [expect.any(String)] });
    expect(h.ctx.projects.get(project.id).phase).toBe("specifying");

    const [pending] = (await h.app.inject({ method: "GET", url: `/api/projects/${project.id}/approvals` })).json<Approval[]>();
    expect(pending).toMatchObject({ gate: "spec", summary: "3 requirements", files: ["docs/SPEC.md"], status: "pending" });
    const res = await h.app.inject({ method: "POST", url: `/api/projects/${project.id}/approvals/${pending!.id}`, payload: { approved: true } });
    expect(res.json<Approval>().status).toBe("approved");

    await h.ctx.orchestrator.idle(project.id);
    expect(approval).toMatchObject({ approved: true, feedback: null });
    expect(h.ctx.projects.get(project.id).phase).toBe("building");
    expect(h.ctx.runs.list(project.id).map((r) => `${r.agent}:${r.status}`)).toEqual(["coder:done", "specifier:done"]);
    expect(published.map((e) => e.type)).toEqual(expect.arrayContaining(["approval.requested", "approval.resolved", "phase.changed"]));
  });

  it("passes 'request changes' feedback back to the orchestrator", async () => {
    let outcome: unknown;
    h.brain.scripts.push(async ({ callTool }) => {
      outcome = await callTool("request_approval", { gate: "spec", summary: "s" });
      return "Revising.";
    });
    const p = await createProject();
    await until(() => h.ctx.gates.list(p.id).length === 1);
    const a = h.ctx.gates.list(p.id)[0]!;
    await h.app.inject({ method: "POST", url: `/api/projects/${p.id}/approvals/${a.id}`, payload: { approved: false, feedback: "Add due dates" } });
    await h.ctx.orchestrator.idle(p.id);
    expect(outcome).toMatchObject({ approved: false, feedback: "Add due dates" });
    // resolving twice is rejected
    const again = await h.app.inject({ method: "POST", url: `/api/projects/${p.id}/approvals/${a.id}`, payload: { approved: true } });
    expect(again.statusCode).toBe(409);
  });

  it("auto-approves disabled gates without creating an approval (AC2)", async () => {
    let outcome: unknown;
    h.brain.scripts.push(async ({ callTool }) => {
      outcome = await callTool("request_approval", { gate: "test_plan", summary: "plan" });
      return "ok";
    });
    const p = await createProject();
    await h.ctx.orchestrator.idle(p.id);
    expect(outcome).toEqual({ approved: true, auto: true });
    expect(h.ctx.gates.list(p.id)).toHaveLength(0);
  });

  it("enforces the fix-round limit in code until the user allows more (AC4)", async () => {
    const results: unknown[] = [];
    h.runtime.scripts.push(async () => reportText("Fixed BUG-1."));
    h.brain.scripts.push(async ({ callTool }) => {
      results.push(await callTool("delegate", { agent: "coder", kind: "fix", task: "Fix BUG-1" }));
      expect((results[0] as { tellUser?: string }).tellUser).toMatch(/tell the user/);
      results.push(await callTool("delegate", { agent: "coder", kind: "fix", task: "Fix BUG-2" }));
      return "Out of fix rounds.";
    });
    const p = await createProject({ maxFixRounds: 1 });
    await h.ctx.orchestrator.idle(p.id);

    expect(results[0]).toMatchObject({ runStatus: "done" });
    expect(results[1]).toMatchObject({ status: "limit_reached", fixRounds: { used: 1, max: 1 } });
    expect(h.ctx.runs.list(p.id)).toHaveLength(1); // the second fix never ran

    const more = await h.app.inject({ method: "POST", url: `/api/projects/${p.id}/fix-rounds`, payload: { add: 2 } });
    expect(more.json<Project>()).toMatchObject({ maxFixRounds: 3, fixRoundsUsed: 1 });

    h.runtime.scripts.push(async () => reportText("Fixed BUG-2."));
    h.brain.scripts.push(async ({ callTool }) => {
      results.push(await callTool("delegate", { agent: "coder", kind: "fix", task: "Fix BUG-2" }));
      return "Fixed.";
    });
    await h.app.inject({ method: "POST", url: `/api/projects/${p.id}/messages`, payload: { text: "Go on" } });
    await h.ctx.orchestrator.idle(p.id);
    expect(results[2]).toMatchObject({ runStatus: "done" });
  });

  it("caps delegations per user message (runaway cap)", async () => {
    h.ctx.settings.update({ maxRunsPerUserMessage: 2 });
    const out: unknown[] = [];
    h.runtime.scripts.push(async () => reportText(), async () => reportText());
    h.brain.scripts.push(async ({ callTool }) => {
      for (let i = 0; i < 3; i++) out.push(await callTool("delegate", { agent: "coder", kind: "build", task: `t${i}` }));
      return "done";
    });
    const p = await createProject();
    await h.ctx.orchestrator.idle(p.id);
    expect(out.map((r) => (r as { status?: string; runStatus?: string }).status ?? (r as { runStatus: string }).runStatus)).toEqual([
      "done",
      "done",
      "limit_reached",
    ]);
    expect(h.ctx.runs.list(p.id)).toHaveLength(2);
  });

  it("delegate_parallel: runs disjoint scopes concurrently, rejects overlaps and too many tasks", async () => {
    const out: unknown[] = [];
    let concurrent = 0;
    let maxConcurrent = 0;
    const slow = async () => {
      maxConcurrent = Math.max(maxConcurrent, ++concurrent);
      await new Promise((r) => setTimeout(r, 30));
      concurrent--;
      return reportText();
    };
    h.runtime.scripts.push(slow, slow);
    h.brain.scripts.push(async ({ callTool }) => {
      out.push(await callTool("delegate_parallel", { tasks: [
        { agent: "coder", kind: "build", task: "a", files: ["src/lib/**"] },
        { agent: "coder", kind: "build", task: "b", files: ["src/lib/todo.ts"] },
      ] }));
      out.push(await callTool("delegate_parallel", { tasks: Array(4).fill({ agent: "coder", kind: "build", task: "x", files: ["a"] }) }));
      out.push(await callTool("delegate_parallel", { tasks: [
        { agent: "coder", kind: "build", task: "api", files: ["src/server/**"] },
        { agent: "coder", kind: "build", task: "ui", files: ["src/web/**"] },
      ] }));
      return "done";
    });
    const p = await createProject();
    await h.ctx.orchestrator.idle(p.id);
    expect(out[0]).toMatchObject({ error: expect.stringContaining("overlap") });
    expect(out[1]).toMatchObject({ error: expect.stringContaining("at most 3") });
    expect((out[2] as { results: unknown[] }).results).toHaveLength(2);
    expect(maxConcurrent).toBe(2);
  });

  it("queues messages sent during a turn and delivers them together as the next turn", async () => {
    let release!: () => void;
    h.brain.scripts.push(async () => {
      await new Promise<void>((r) => (release = r));
      return "first";
    });
    h.brain.scripts.push(async () => "second");
    const p = await createProject();
    await until(() => h.brain.calls.length === 1);
    await h.app.inject({ method: "POST", url: `/api/projects/${p.id}/messages`, payload: { text: "also add tags" } });
    await h.app.inject({ method: "POST", url: `/api/projects/${p.id}/messages`, payload: { text: "and dark mode" } });
    expect(h.ctx.orchestrator.liveStatus(p.id)).toMatchObject({ orchestratorBusy: true, queuedMessages: 2 });
    release();
    await h.ctx.orchestrator.idle(p.id);
    // the queued messages reach the orchestrator together, marked as written during its turn …
    const second = h.brain.calls[1]!.prompt;
    expect(second).toContain("While you were busy");
    expect(second.indexOf("also add tags")).toBeLessThan(second.indexOf("and dark mode"));
    // … and the user got an immediate, tool-less answer to each one
    expect(h.brain.quickCalls.map((c) => c.prompt)).toEqual(["also add tags", "and dark mode"]);
    expect(h.brain.quickCalls[0]!.options.tools).toEqual([]);
    expect(h.brain.quickCalls[0]!.options.mcpServers).toBeUndefined();
    expect(h.brain.quickCalls[0]!.systemPrompt).toContain("# Current project state");
    const chat = (await messages(p.id)).map((m) => `${m.role}:${m.content}`);
    expect(chat).toEqual(expect.arrayContaining(["assistant:Quick answer to: also add tags", "assistant:Quick answer to: and dark mode"]));
  });

  it("Stop all: aborts the turn, closes pending approvals, sets phase stopped", async () => {
    h.brain.scripts.push(async ({ callTool }) => {
      await callTool("request_approval", { gate: "spec", summary: "s" });
      return "never";
    });
    const p = await createProject();
    await until(() => h.ctx.gates.list(p.id).length === 1);
    await h.app.inject({ method: "POST", url: `/api/projects/${p.id}/stop` });
    await h.ctx.orchestrator.idle(p.id);
    expect(h.ctx.gates.list(p.id)[0]).toMatchObject({ status: "changes_requested", feedback: "stopped by user" });
    expect(h.ctx.projects.get(p.id).phase).toBe("stopped");
    expect((await messages(p.id)).at(-1)).toMatchObject({ role: "system", content: "Stopped." });
  });

  it("an approval resolved after a restart (no waiter) starts a new turn with the decision", async () => {
    h.brain.scripts.push(async () => "noted");
    const p = await createProject();
    await h.ctx.orchestrator.idle(p.id);
    // simulate an approval left pending by a previous server process
    h.ctx.db.insert(approvals).values({ id: "old", projectId: p.id, gate: "spec", summary: "s", filesJson: [] }).run();
    h.brain.scripts.push(async () => "continuing");
    await h.app.inject({ method: "POST", url: `/api/projects/${p.id}/approvals/old`, payload: { approved: true } });
    await h.ctx.orchestrator.idle(p.id);
    expect(h.brain.calls.at(-1)!.prompt).toMatch(/^\[ac2\] The user approved the "spec" gate/);
  });

  it("without a credential it explains instead of calling the model", async () => {
    h.ctx.secrets.update({ anthropicApiKey: null });
    const p = await createProject();
    await h.ctx.orchestrator.idle(p.id);
    expect(h.brain.calls).toHaveLength(0);
    expect((await messages(p.id)).at(-1)?.content).toMatch(/No Anthropic API key/);
  });

  it("starts a fresh session when resuming the stored one fails", async () => {
    h.brain.scripts.push(async () => "first");
    const p = await createProject();
    await h.ctx.orchestrator.idle(p.id);
    h.brain.failNextWith = new Error("No conversation found with session ID");
    h.brain.scripts.push(async () => "fresh");
    await h.app.inject({ method: "POST", url: `/api/projects/${p.id}/messages`, payload: { text: "hi" } });
    await h.ctx.orchestrator.idle(p.id);
    expect(h.brain.calls.slice(1).map((c) => c.options.resume)).toEqual([`session-${p.id}`, undefined]);
    expect((await messages(p.id)).at(-1)?.content).toBe("fresh");
  });

  it("read_file / list_files stay inside the project folder", async () => {
    const out: unknown[] = [];
    h.brain.scripts.push(async ({ callTool }) => {
      out.push(await callTool("list_files"));
      out.push(await callTool("read_file", { path: "docs/IDEA.md" }));
      for (const path of ["../../secrets.json", "/etc/passwd", "escape/x"]) {
        out.push(await callTool("read_file", { path }).catch((e: Error) => e.message));
      }
      return "ok";
    });
    const res = await h.app.inject({ method: "POST", url: "/api/projects", payload: { name: "Files", idea: "files" } });
    const p = res.json<Project>();
    symlinkSync(h.dataDir, join(h.ctx.projects.dirOf(p), "escape"));
    await h.ctx.orchestrator.idle(p.id);
    expect((out[0] as { entries: { path: string }[] }).entries.map((e) => e.path)).toEqual(expect.arrayContaining(["docs", "docs/IDEA.md", ".gitignore"]));
    expect(out[1]).toMatchObject({ content: "# Idea\n\nfiles\n" });
    expect(out.slice(2)).toEqual([
      expect.stringMatching(/No such file|inside the project/),
      expect.stringMatching(/No such file|inside the project/),
      expect.stringMatching(/No such file|inside the project/),
    ]);
  });
});

describe("findScopeConflict", () => {
  const t = (...files: string[][]) => files.map((f) => ({ agent: "coder", files: f }));
  it.each([
    [t(["src/server/**"], ["src/web/**"]), false],
    [t(["src/a.ts"], ["src/b.ts"]), false],
    [t(["src/**"], ["src/a.ts"]), true],
    [t(["src/lib"], ["src/lib/x.ts"]), true],
    [t(["src/a.ts"], ["src/a.ts"]), true],
    [t(["**/*.ts"], ["README.md"]), true],
    [t(["src/server/**"], ["src/web/**"], ["src/server/db.ts"]), true],
  ])("%#", (tasks, conflict) => {
    expect(findScopeConflict(tasks) !== null).toBe(conflict);
  });
  it("rejects parallel tasks without a scope", () => {
    expect(findScopeConflict([{ agent: "coder" }, { agent: "tester", files: ["docs/reports/**"] }])).toMatch(/no files scope/);
  });
});
