import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project, Run } from "@ac2/shared";
import { RunQueue } from "../src/runs/runQueue.js";
import { createHarness, reportText, type AgentScript, type TestHarness } from "./helpers.js";

async function until(predicate: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > end) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** An agent that keeps working until it is stopped (or released). */
function blockingAgent() {
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  let started = false;
  const script: AgentScript = async ({ signal }) => {
    started = true;
    await Promise.race([released, new Promise((r) => signal.addEventListener("abort", r))]);
    return reportText("Finished.");
  };
  return { script, release, started: () => started };
}

describe("RunQueue", () => {
  it("serves FIFO but lets other projects pass a project at its cap", async () => {
    const q = new RunQueue(() => ({ global: 2, perProject: 1 }));
    const order: string[] = [];
    const a1 = await q.acquire("A");
    const a2 = q.acquire("A").then((r) => (order.push("A2"), r));
    const b1 = q.acquire("B").then((r) => (order.push("B1"), r));
    await b1;
    expect(order).toEqual(["B1"]); // A2 waits for A's slot, B1 is not blocked behind it
    expect(q.queued("A")).toBe(1);
    a1();
    (await a2)();
    expect(order).toEqual(["B1", "A2"]);
  });

  it("cancels a waiting acquire", async () => {
    const q = new RunQueue(() => ({ global: 1, perProject: 1 }));
    await q.acquire("A");
    const ac = new AbortController();
    const waiting = q.acquire("A", ac.signal);
    ac.abort();
    await expect(waiting).rejects.toThrow("cancelled while queued");
    expect(q.queued()).toBe(0);
  });
});

describe("hardening", () => {
  let h: TestHarness;
  beforeEach(async () => {
    h = await createHarness();
    h.ctx.secrets.update({ anthropicApiKey: "sk-ant-test-key-000000" });
  });
  afterEach(async () => {
    await h.close();
  });

  const newProject = async (name: string): Promise<Project> => {
    h.brain.scripts.push(async () => "ok");
    const p = (await h.app.inject({ method: "POST", url: "/api/projects", payload: { name, idea: "x" } })).json<Project>();
    await h.ctx.orchestrator.idle(p.id);
    return p;
  };

  it("queues runs beyond maxConcurrentRuns and starts them when a slot frees", async () => {
    h.ctx.settings.update({ maxConcurrentRuns: 1 });
    const p = await newProject("Queue");
    const first = blockingAgent();
    h.runtime.scripts.push(first.script, async () => reportText("Second."));

    const r1 = h.ctx.runs.run(p.id, { agent: "coder", kind: "build", task: "one" });
    await until(first.started);
    const r2 = h.ctx.runs.run(p.id, { agent: "tester", kind: "verify", task: "two" });
    await until(() => h.ctx.runs.list(p.id).some((r) => r.status === "queued"));

    const queued = h.ctx.runs.list(p.id).find((r) => r.agent === "tester")!;
    expect(queued).toMatchObject({ status: "queued", startedAt: null });
    expect(queued.queuedAt).toBeTruthy();
    expect(h.runtime.execEnvs).toHaveLength(1); // nothing exec'd for the queued run

    first.release();
    expect((await r1).run.status).toBe("done");
    const second = (await r2).run;
    expect(second.status).toBe("done");
    expect(second.startedAt! >= second.queuedAt!).toBe(true);
  });

  it("Stop on a queued run cancels it without touching the container", async () => {
    h.ctx.settings.update({ maxParallelAgents: 1 });
    const p = await newProject("StopQueued");
    const first = blockingAgent();
    h.runtime.scripts.push(first.script);
    const r1 = h.ctx.runs.run(p.id, { agent: "coder", kind: "build", task: "one" });
    await until(first.started);
    const r2 = h.ctx.runs.run(p.id, { agent: "coder", kind: "build", task: "two" });
    await until(() => h.ctx.runs.list(p.id).some((r) => r.status === "queued"));

    const queuedId = h.ctx.runs.list(p.id).find((r) => r.status === "queued")!.id;
    await h.ctx.runs.stop(queuedId);
    expect(await r2).toMatchObject({ run: { status: "stopped", startedAt: null }, report: { summary: "stopped" } });
    expect(h.runtime.execEnvs).toHaveLength(1);
    first.release();
    await r1;
  });

  it("times out a run after the agent's timeout and reports it", async () => {
    const p = await newProject("Timeout");
    const coder = h.ctx.agents.get("coder");
    const { agent: _a, ...rest } = coder;
    h.ctx.agents.update("coder", { ...rest, timeoutS: 1 });
    const stuck = blockingAgent();
    h.runtime.scripts.push(stuck.script);
    const { run, report } = await h.ctx.runs.run(p.id, { agent: "coder", kind: "build", task: "forever" });
    expect(run.status).toBe("failed");
    expect(report.summary).toBe("timeout");
  });

  it("two projects run at the same time; Stop all on one does not affect the other (AC7)", async () => {
    const a = await newProject("Alpha");
    const b = await newProject("Beta");
    const agentA = blockingAgent();
    const agentB = blockingAgent();
    h.runtime.scripts.push(agentA.script, agentB.script);

    const runA = h.ctx.runs.run(a.id, { agent: "coder", kind: "build", task: "a" });
    await until(agentA.started);
    const runB = h.ctx.runs.run(b.id, { agent: "coder", kind: "build", task: "b" });
    await until(agentB.started);
    expect(h.ctx.orchestrator.liveStatus(a.id).activeRunIds).toHaveLength(1);
    expect(h.ctx.orchestrator.liveStatus(b.id).activeRunIds).toHaveLength(1);

    const stop = await h.app.inject({ method: "POST", url: `/api/projects/${a.id}/stop` });
    expect(stop.json()).toEqual({ stopped: 1 });
    expect((await runA).run.status).toBe("stopped");
    expect(h.ctx.projects.get(a.id).phase).toBe("stopped");

    expect(h.ctx.runs.list(b.id)[0]!.status).toBe("running");
    expect(h.ctx.projects.get(b.id).phase).not.toBe("stopped");
    agentB.release();
    expect((await runB).run.status).toBe("done");
  });

  it("lists queued runs too (run cards show QUEUED)", async () => {
    h.ctx.settings.update({ maxConcurrentRuns: 1 });
    const p = await newProject("List");
    const first = blockingAgent();
    h.runtime.scripts.push(first.script, async () => reportText());
    const r1 = h.ctx.runs.run(p.id, { agent: "coder", kind: "build", task: "one" });
    await until(first.started);
    const r2 = h.ctx.runs.run(p.id, { agent: "coder", kind: "build", task: "two" });
    await until(() => h.ctx.runs.list(p.id).length === 2);
    const listed = (await h.app.inject({ method: "GET", url: `/api/projects/${p.id}/runs` })).json<Run[]>();
    expect(listed.map((r) => r.status)).toEqual(["queued", "running"]); // newest first
    first.release();
    await Promise.all([r1, r2]);
  });
});
