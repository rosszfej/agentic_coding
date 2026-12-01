import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type SettingsResponse } from "@ac2/shared";
import { routes } from "../src/router";

function settingsResponse(over: Partial<SettingsResponse> = {}): SettingsResponse {
  return {
    settings: DEFAULT_SETTINGS,
    secrets: {
      anthropicApiKey: { set: true, masked: "sk-ant-…WXYZ" },
      claudeOauthToken: { set: false, masked: null },
    },
    server: { dataDir: "/tmp/ac2", host: "127.0.0.1", port: 4310, hostIsLoopback: true },
    ...over,
  };
}

type Handler = (init?: RequestInit) => unknown;
let handlers: Record<string, Handler>;

beforeEach(() => {
  handlers = {
    "GET /api/settings": () => settingsResponse(),
    "GET /api/docker/status": () => ({
      available: false,
      version: null,
      workspaceImage: { name: "ac2-workspace:latest", present: false },
      build: { state: "idle", startedAt: null, finishedAt: null, error: null, logTail: [] },
      error: "connect ENOENT",
    }),
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const key = `${init?.method ?? "GET"} ${String(input)}`;
    const h = handlers[key];
    if (!h) return new Response(JSON.stringify({ error: "not_found", message: key }), { status: 404 });
    return new Response(JSON.stringify(h(init)), { status: 200, headers: { "content-type": "application/json" } });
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
}

describe("Settings page", () => {
  it("shows masked credentials, never an input pre-filled with a secret", async () => {
    renderAt("/settings");
    expect(await screen.findByText("sk-ant-…WXYZ")).toBeInTheDocument();
    for (const input of screen.getAllByPlaceholderText(/paste/i)) expect(input).toHaveValue("");
    expect(await screen.findByText(/Not reachable/)).toBeInTheDocument();
  });

  it("switches LLM mode via PUT /api/settings", async () => {
    let sent: unknown;
    handlers["PUT /api/settings"] = (init) => {
      sent = JSON.parse(String(init?.body));
      return settingsResponse({ settings: { ...DEFAULT_SETTINGS, llmMode: "subscription" } });
    };
    renderAt("/settings");
    await userEvent.click(await screen.findByLabelText("Claude subscription"));
    await waitFor(() => expect(sent).toEqual({ settings: { llmMode: "subscription" } }));
    expect(await screen.findByText(/Claude Code OAuth token \(active\)/)).toBeInTheDocument();
  });

  it("runs Test connection for the row's mode and shows the result", async () => {
    handlers["POST /api/settings/test-connection"] = (init) => ({
      ok: true,
      mode: JSON.parse(String(init?.body)).mode,
      model: "claude-haiku-5-5",
      durationMs: 812,
    });
    renderAt("/settings");
    const [apiKeyTest] = await screen.findAllByRole("button", { name: "Test connection" });
    await userEvent.click(apiKeyTest!);
    expect(await screen.findByText("OK (812 ms)")).toBeInTheDocument();
  });

  it("defaults form: clean until edited, confirms the save", async () => {
    handlers["PUT /api/settings"] = (init) => {
      const body = JSON.parse(String(init?.body)) as { settings: Partial<typeof DEFAULT_SETTINGS> };
      return settingsResponse({ settings: { ...DEFAULT_SETTINGS, ...body.settings } });
    };
    renderAt("/settings");
    const save = await screen.findByRole("button", { name: "Save defaults" });
    expect(save).toBeDisabled();
    const rounds = screen.getByLabelText("Max fix rounds");
    await userEvent.clear(rounds);
    await userEvent.type(rounds, "7");
    expect(save).toBeEnabled();
    await userEvent.click(save);
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(save).toBeDisabled();
  });

  it("edits the egress allowlist one domain per line", async () => {
    let sent: { settings?: { egressAllowlist?: string[] } } | undefined;
    handlers["PUT /api/settings"] = (init) => {
      sent = JSON.parse(String(init?.body));
      return settingsResponse();
    };
    renderAt("/settings");
    const box = await screen.findByLabelText(/Egress allowlist/);
    await userEvent.type(box, "{End}{Enter}*.githubusercontent.com");
    expect(box).toHaveValue("registry.npmjs.org\n*.githubusercontent.com");
    await userEvent.click(screen.getByRole("button", { name: "Save defaults" }));
    await waitFor(() => expect(sent?.settings?.egressAllowlist).toEqual(["registry.npmjs.org", "*.githubusercontent.com"]));
  });

  it("shows the exposure banner when bound to a non-loopback host", async () => {
    handlers["GET /api/settings"] = () =>
      settingsResponse({ server: { dataDir: "/tmp", host: "0.0.0.0", port: 4310, hostIsLoopback: false } });
    renderAt("/projects");
    expect(await screen.findByRole("alert")).toHaveTextContent("not a loopback address");
  });
});
