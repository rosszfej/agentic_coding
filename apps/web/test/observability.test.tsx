import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type Project, type Run, type RunEvent, type ServerEvent, type Traceability } from "@ac2/shared";
import { toActivityLines } from "../src/features/projects/activity/lines";
import { routes } from "../src/router";

class FakeWebSocket {
  static last: FakeWebSocket | null = null;
  readyState = 1;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    FakeWebSocket.last = this;
    queueMicrotask(() => this.onopen?.());
  }
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  emit(e: Omit<ServerEvent, "ts">) {
    act(() => this.onmessage?.({ data: JSON.stringify({ ...e, ts: "2026-12-01T10:00:00.000Z" }) }));
  }
}
vi.stubGlobal("WebSocket", Object.assign(FakeWebSocket, { OPEN: 1 }));

const ev = (seq: number, type: string, payload: unknown): RunEvent => ({ seq, type, payload, ts: `2026-12-01T10:00:${String(seq).padStart(2, "0")}.000Z` });
const assistant = (content: unknown[]) => ({ type: "assistant", message: { content } });

describe("toActivityLines", () => {
  it("maps text, tool calls, tool output and every denial", () => {
    const lines = toActivityLines([
      ev(0, "runner.started", { model: "m" }),
      ev(1, "sdk", assistant([{ type: "text", text: "Reading the spec" }, { type: "tool_use", name: "Bash", input: { command: "pnpm test" } }])),
      ev(2, "sdk", { type: "user", message: { content: [{ type: "tool_result", content: "3 passed\nall good" }] } }),
      ev(3, "policy.denied", { tool: "Write", path: "tests/a.ts", reason: "denied by policy" }),
      ev(4, "proxy.request", { route: "connect", target: "evil.com:443", allowed: false, reason: "not allowlisted" }),
      ev(5, "proxy.request", { route: "llm", target: "POST /v1/messages", allowed: true }),
      ev(6, "bash.command", { command: "pnpm test" }),
      ev(7, "commit", { sha: "abcdef1234", message: "Built" }),
    ]);
    expect(lines.map((l) => [l.kind, l.text])).toEqual([
      ["info", "Started (m)"],
      ["text", "Reading the spec"],
      ["tool", "Bash $ pnpm test"],
      ["output", "3 passed"],
      ["denied", "DENIED Write tests/a.ts — denied by policy"],
      ["denied", "DENIED network evil.com:443 — not allowlisted"],
      ["commit", "Commit abcdef12 Built"],
    ]);
    expect(lines[3]!.detail).toBe("3 passed\nall good");
  });

  it("shows one elapsed-time line for a tool call that is still running, and only while live", () => {
    const events = [
      ev(0, "sdk", assistant([{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "pnpm test:e2e" } }])),
      ev(1, "sdk", { type: "tool_progress", parent_tool_use_id: "tu1", tool_name: "Bash", elapsed_time_seconds: 30 }),
      ev(2, "sdk", { type: "tool_progress", parent_tool_use_id: "tu1", tool_name: "Bash", elapsed_time_seconds: 390 }),
    ];
    expect(toActivityLines(events, { live: true }).map((l) => [l.kind, l.text])).toEqual([
      ["tool", "Bash $ pnpm test:e2e"],
      ["running", "Bash running · 6m 30s"],
    ]);
    expect(toActivityLines(events).map((l) => l.kind)).toEqual(["tool"]); // finished lanes: no stale timer
    const done = [...events, ev(3, "sdk", { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: "59 failed" }] } })];
    expect(toActivityLines(done, { live: true }).map((l) => l.kind)).toEqual(["tool", "output"]);
  });

  it("drops allowed network requests (hundreds per install) but keeps denials", () => {
    const events = Array.from({ length: 300 }, (_, i) => ev(i, "proxy.request", { route: "connect", target: "registry.npmjs.org:443", allowed: true }));
    events.push(ev(300, "proxy.request", { route: "connect", target: "evil.com:443", allowed: false, reason: "not allowlisted" }));
    expect(toActivityLines(events).map((l) => l.text)).toEqual(["DENIED network evil.com:443 — not allowlisted"]);
  });
});

/* ---------- workspace tabs ---------- */

const PROJECT: Project = {
  id: "p1", slug: "todo", name: "Todo", idea: "x", phase: "verifying",
  gates: { spec: true, test_plan: false, fix_round: false, final: true },
  maxFixRounds: 5, fixRoundsUsed: 0, containerId: "c", previewPort: 1,
  createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z",
};
const run = (id: string, agent: Run["agent"], status: Run["status"], extra: Partial<Run> = {}): Run => ({
  id, projectId: "p1", agent, kind: "build", task: `${agent} task`, status, model: "m", skillVersionId: "v", skillVersion: 1,
  report: null, commitSha: null, queuedAt: null, startedAt: `2026-12-01T10:0${id.length}:00.000Z`, finishedAt: null, ...extra,
});
const TESTER = run("r3", "tester", "done", {
  report: {
    status: "done", summary: "Run 2: 9/10", artifacts: [],
    results: {
      passed: 9, failed: 1, skipped: 0,
      bugs: [{ id: "BUG-1", testId: "TC-002", severity: "major", title: "Filter broken", steps: "1. click", expected: "hidden", actual: "shown" }],
      tests: [
        { id: "TC-001", title: "TC-001 adds", file: "tests/unit/a.test.ts", level: "unit", status: "passed" },
        { id: "TC-002", title: "TC-002 filter", file: "tests/e2e/f.spec.ts", level: "e2e", status: "failed" },
      ],
    },
  },
});

let handlers: Record<string, () => unknown>;
beforeEach(() => {
  handlers = {
    "GET /api/settings": () => ({ settings: DEFAULT_SETTINGS, secrets: { anthropicApiKey: { set: true, masked: "x" }, claudeOauthToken: { set: false, masked: null } }, server: { dataDir: "/d", host: "127.0.0.1", port: 4310, hostIsLoopback: true } }),
    "GET /api/docker/status": () => ({ available: true, version: "29", workspaceImage: { name: "i", present: true }, build: { state: "idle", startedAt: null, finishedAt: null, error: null, logTail: [] } }),
    "GET /api/projects/p1": () => PROJECT,
    "GET /api/projects/p1/messages": () => [],
    "GET /api/projects/p1/approvals": () => [],
    "GET /api/projects/p1/status": () => ({ orchestratorBusy: true, queuedMessages: 0, activeRunIds: ["r1"], pendingApprovalIds: [] }),
    "GET /api/projects/p1/runs": () => [run("r1", "coder", "running"), run("r22", "specifier", "done"), TESTER],
    "GET /api/runs/r1/events": () => [ev(0, "runner.started", { model: "m" })],
    "GET /api/runs/r22/events": () => [ev(0, "sdk", assistant([{ type: "text", text: "Spec written" }]))],
    "GET /api/runs/r3/events": () => [],
    "GET /api/projects/p1/files": () => ({ entries: [{ path: "docs", type: "dir" }, { path: "docs/SPEC.md", type: "file", size: 10 }], truncated: false }),
    "GET /api/projects/p1/traceability": (): Traceability => ({
      report: "docs/reports/test-run-2.json",
      basis: "tests",
      docs: { spec: true, testPlan: true },
      requirements: [{ id: "REQ-001", title: "Add todos", removed: false, criteria: [
        { id: "AC-001.1", text: "adds", tests: [{ id: "TC-001", status: "passed" }, { id: "TC-002", status: "failed" }] },
        { id: "AC-001.2", text: "validates", tests: [] },
      ] }],
    }),
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const key = `${init?.method ?? "GET"} ${String(input)}`;
    const h = handlers[key];
    if (!h) return new Response(JSON.stringify({ error: "not_found", message: key }), { status: 404 });
    return new Response(JSON.stringify(h()), { status: 200, headers: { "content-type": "application/json" } });
  });
});

function renderWorkspace() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ["/projects/p1"] })} />
    </QueryClientProvider>,
  );
}

describe("centre tabs", () => {
  it("shows one Activity lane per run and appends live events to the running lane", async () => {
    renderWorkspace();
    const lane = await screen.findByRole("region", { name: "Coder build: RUNNING" });
    expect(await within(lane).findByText("Started (m)")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Specifier build: DONE" })).toHaveTextContent("Spec written");

    await waitFor(() => expect(FakeWebSocket.last?.sent).toContainEqual({ type: "subscribe", projectId: "p1" }));
    FakeWebSocket.last!.emit({ type: "run.event", projectId: "p1", payload: { runId: "r1", ...ev(1, "policy.denied", { tool: "Edit", path: "tests/x.ts", reason: "no" }) } });
    const denied = await within(lane).findByText(/DENIED Edit tests\/x.ts/);
    expect(denied.closest("li")).toHaveClass("bg-danger");
    expect(denied).toHaveClass("cursor-block"); // live line
  });

  it("filters Activity by clicking an agent in the party", async () => {
    renderWorkspace();
    await screen.findByRole("region", { name: "Coder build: RUNNING" });
    await userEvent.click(screen.getByRole("button", { name: /Specifier: DONE/ }));
    expect(screen.queryByRole("region", { name: "Coder build: RUNNING" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Specifier build: DONE" })).toBeInTheDocument();
  });

  it("Tests tab: counts, bugs and the history with a table alternative", async () => {
    renderWorkspace();
    await userEvent.click(await screen.findByRole("tab", { name: "Tests" }));
    const latest = screen.getByLabelText("Latest test run");
    expect(latest).toHaveTextContent("PASS9");
    expect(latest).toHaveTextContent("FAIL1");
    expect(screen.getByText(/BUG-1 Filter broken/)).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Test results of 1 runs" })).toBeInTheDocument();
    const cases = screen.getByRole("region", { name: "Test cases" });
    expect(within(cases).getByText("Test cases (2, 1 failing)")).toBeInTheDocument();
    expect(within(cases).getAllByRole("listitem")[0]).toHaveTextContent(/FAIL.*TC-002 filter/); // failures first
  });

  it("Docs tab: traceability REQ → AC → TC → result, flags criteria without tests", async () => {
    renderWorkspace();
    await userEvent.click(await screen.findByRole("tab", { name: "Docs" }));
    const table = await screen.findByRole("table");
    expect(within(table).getByText("REQ-001")).toBeInTheDocument();
    const rows = within(table).getAllByRole("row");
    expect(rows[1]).toHaveTextContent(/TC-001\s*PASS/);
    expect(rows[1]).toHaveTextContent(/TC-002\s*FAIL/);
    expect(rows[2]).toHaveTextContent("NO TEST");
    expect(screen.getByRole("tab", { name: "Test plan" })).toBeDisabled(); // file not in the listing
  });
});
