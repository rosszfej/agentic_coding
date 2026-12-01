import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type Approval, type ChatMessage, type Project, type Run, type ServerEvent } from "@ac2/shared";
import { Hearts } from "../src/components/pixel/Hearts";
import { StageMap, stageOf } from "../src/components/pixel/StageMap";
import { routes } from "../src/router";

/* ---------- fakes ---------- */

class FakeWebSocket {
  static OPEN = 1;
  static last: FakeWebSocket | null = null;
  readyState = 1;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    FakeWebSocket.last = this;
    queueMicrotask(() => this.onopen?.());
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  emit(e: Omit<ServerEvent, "ts">) {
    act(() => this.onmessage?.({ data: JSON.stringify({ ...e, ts: new Date().toISOString() }) }));
  }
}
vi.stubGlobal("WebSocket", FakeWebSocket);

const PROJECT: Project = {
  id: "p1",
  slug: "todo",
  name: "Todo",
  idea: "A todo app",
  phase: "specifying",
  gates: { spec: true, test_plan: false, fix_round: false, final: true },
  maxFixRounds: 5,
  fixRoundsUsed: 2,
  containerId: null,
  previewPort: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};
const msg = (id: string, role: ChatMessage["role"], content: string, t: string): ChatMessage => ({
  id,
  projectId: "p1",
  role,
  content,
  createdAt: `2026-12-01T10:00:0${t}.000Z`,
});
const RUN: Run = {
  id: "r1",
  projectId: "p1",
  agent: "specifier",
  kind: "initial",
  task: "spec",
  status: "done",
  model: "claude-opus-5-5",
  skillVersionId: "v",
  skillVersion: 1,
  report: { status: "done", summary: "Spec with 4 requirements.", artifacts: [] },
  commitSha: "abc",
  queuedAt: "2026-12-01T10:00:02.000Z",
  startedAt: "2026-12-01T10:00:02.000Z",
  finishedAt: "2026-12-01T10:01:30.000Z",
};
const APPROVAL: Approval = {
  id: "a1",
  projectId: "p1",
  gate: "spec",
  summary: "4 requirements, 11 acceptance criteria",
  files: ["docs/SPEC.md"],
  status: "pending",
  feedback: null,
  createdAt: "2026-12-01T10:01:31.000Z",
  resolvedAt: null,
};

type Handler = (body: unknown) => unknown;
let handlers: Record<string, Handler>;
let requests: { key: string; body: unknown }[];

beforeEach(() => {
  requests = [];
  handlers = {
    "GET /api/settings": () => ({
      settings: DEFAULT_SETTINGS,
      secrets: { anthropicApiKey: { set: true, masked: "x" }, claudeOauthToken: { set: false, masked: null } },
      server: { dataDir: "/d", host: "127.0.0.1", port: 4310, hostIsLoopback: true },
    }),
    "GET /api/docker/status": () => ({
      available: true,
      version: "29",
      workspaceImage: { name: "ac2-workspace:latest", present: true },
      build: { state: "idle", startedAt: null, finishedAt: null, error: null, logTail: [] },
    }),
    "GET /api/projects": () => [PROJECT],
    "GET /api/projects/p1": () => PROJECT,
    "GET /api/projects/p1/messages": () => [msg("m1", "user", "A todo app", "0"), msg("m2", "assistant", "Writing the spec.", "1")],
    "GET /api/projects/p1/runs": () => [RUN],
    "GET /api/projects/p1/approvals": () => [APPROVAL],
    "GET /api/projects/p1/status": () => ({ orchestratorBusy: true, queuedMessages: 0, activeRunIds: [], pendingApprovalIds: ["a1"] }),
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const key = `${init?.method ?? "GET"} ${String(input)}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ key, body });
    const h = handlers[key];
    if (!h) return new Response(JSON.stringify({ error: "not_found", message: key }), { status: 404 });
    return new Response(JSON.stringify(h(body)), { status: 200, headers: { "content-type": "application/json" } });
  });
});

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

/* ---------- tests ---------- */

describe("Project workspace", () => {
  it("shows chat history, run card and the pending approval card", async () => {
    renderAt("/projects/p1");
    const chat = await screen.findByRole("region", { name: "Chat with the Orchestrator" });
    expect(await within(chat).findByText("Writing the spec.")).toBeInTheDocument();
    expect(within(chat).getByLabelText(/Specifier initial run: DONE/)).toHaveTextContent("Spec with 4 requirements.");
    expect(within(chat).getByText("1m 28s")).toBeInTheDocument();
    const card = within(chat).getByRole("group", { name: "Approve the spec" });
    expect(card).toHaveTextContent("4 requirements, 11 acceptance criteria");
    expect(screen.getByRole("img", { name: "Stage: SPEC" })).toBeInTheDocument();
    expect(screen.getByText("FIX ROUNDS LEFT · 3 OF 5")).toBeInTheDocument();
    expect(screen.getByText("WAITING")).toBeInTheDocument(); // orchestrator in the party
  });

  it("approves a gate and reflects the resolution pushed over the WebSocket", async () => {
    handlers["POST /api/projects/p1/approvals/a1"] = () => ({ ...APPROVAL, status: "approved", resolvedAt: "x" });
    renderAt("/projects/p1");
    const card = await screen.findByRole("group", { name: "Approve the spec" });
    await userEvent.click(within(card).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(requests.at(-1)).toEqual({ key: "POST /api/projects/p1/approvals/a1", body: { approved: true } }));

    FakeWebSocket.last!.emit({ type: "approval.resolved", projectId: "p1", payload: { ...APPROVAL, status: "approved", resolvedAt: "x" } });
    expect(await screen.findByText("APPROVED")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Approve the spec" })).not.toBeInTheDocument();
  });

  it("sends 'changes' with feedback", async () => {
    handlers["POST /api/projects/p1/approvals/a1"] = () => ({ ...APPROVAL, status: "changes_requested" });
    renderAt("/projects/p1");
    const card = await screen.findByRole("group", { name: "Approve the spec" });
    await userEvent.click(within(card).getByRole("button", { name: "Changes" }));
    await userEvent.type(within(card).getByLabelText("What should change?"), "Add due dates");
    await userEvent.click(within(card).getByRole("button", { name: "Send changes" }));
    await waitFor(() =>
      expect(requests.at(-1)).toEqual({ key: "POST /api/projects/p1/approvals/a1", body: { approved: false, feedback: "Add due dates" } }),
    );
  });

  it("streams the reply live, then replaces it with the stored message", async () => {
    renderAt("/projects/p1");
    await screen.findByText("Writing the spec.");
    await waitFor(() => expect(FakeWebSocket.last?.sent).toContainEqual({ type: "subscribe", projectId: "p1" }));
    const ws = FakeWebSocket.last!;
    ws.emit({ type: "chat.delta", projectId: "p1", payload: { turnId: "t", text: "Spec is " } });
    ws.emit({ type: "chat.delta", projectId: "p1", payload: { turnId: "t", text: "ready." } });
    expect(await screen.findByText("Spec is ready.")).toHaveClass("cursor-block");
    ws.emit({ type: "chat.message", projectId: "p1", payload: msg("m3", "assistant", "Spec is ready.", "9") });
    await waitFor(() => expect(screen.getByText("Spec is ready.")).not.toHaveClass("cursor-block"));
    expect(screen.getAllByText("Spec is ready.")).toHaveLength(1);
  });

  it("sends a chat message with Enter", async () => {
    handlers["POST /api/projects/p1/messages"] = (b) => msg("m4", "user", (b as { text: string }).text, "5");
    renderAt("/projects/p1");
    const box = await screen.findByLabelText("Message to the Orchestrator");
    await userEvent.type(box, "Make it blue{Enter}");
    await waitFor(() => expect(requests.at(-1)).toEqual({ key: "POST /api/projects/p1/messages", body: { text: "Make it blue" } }));
    await waitFor(() => expect(box).toHaveValue(""));
  });

  it("offers more fix rounds only when they are used up", async () => {
    handlers["GET /api/projects/p1"] = () => ({ ...PROJECT, fixRoundsUsed: 5 });
    handlers["POST /api/projects/p1/fix-rounds"] = () => ({ ...PROJECT, fixRoundsUsed: 5, maxFixRounds: 7 });
    renderAt("/projects/p1");
    await userEvent.click(await screen.findByRole("button", { name: "Allow 2 more fix rounds" }));
    await waitFor(() => expect(requests.at(-1)).toEqual({ key: "POST /api/projects/p1/fix-rounds", body: { add: 2 } }));
    expect(await screen.findByText("FIX ROUNDS LEFT · 2 OF 7")).toBeInTheDocument();
  });
});

describe("Projects page", () => {
  it("creates a project from an idea with the default gates and opens it", async () => {
    handlers["POST /api/projects"] = () => PROJECT;
    const router = renderAt("/projects");
    await userEvent.click(await screen.findByRole("button", { name: "New project" }));
    await userEvent.type(screen.getByLabelText("Name"), "Todo");
    await userEvent.type(screen.getByLabelText(/^Idea/), "A todo app");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() =>
      expect(requests.find((r) => r.key === "POST /api/projects")?.body).toEqual({
        name: "Todo",
        idea: "A todo app",
        gates: DEFAULT_SETTINGS.gateDefaults,
        maxFixRounds: 5,
      }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/projects/p1"));
  });
});

describe("pixel elements", () => {
  it("maps phases to stages, keeping the block while waiting", () => {
    expect(stageOf("fixing")).toBe("BUILD");
    expect(stageOf("awaiting_user", "tester")).toBe("VERIFY");
    expect(stageOf("stopped", null)).toBe("IDEA");
  });

  it("labels the stage map and hearts in words", () => {
    render(
      <>
        <StageMap phase="awaiting_user" lastRunAgent="specifier" />
        <Hearts used={1} max={12} />
      </>,
    );
    expect(screen.getByRole("img", { name: "Stage: SPEC (waiting for you)" })).toBeInTheDocument();
    expect(screen.getByText("FIX ROUNDS LEFT · 11 OF 12")).toBeInTheDocument();
  });
});
