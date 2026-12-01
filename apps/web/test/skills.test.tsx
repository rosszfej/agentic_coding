import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type AgentSettings, type SkillDetail, type SkillSummary } from "@ac2/shared";
import { routes } from "../src/router";

// Monaco needs a real browser; a textarea stands in for the editor, <pre>s for the diff.
vi.mock("../src/lib/monaco", () => ({
  CodeEditor: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea aria-label="Skill source" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
  CodeDiff: ({ original, modified }: { original: string; modified: string }) => (
    <div aria-label="Diff">
      <pre>{original}</pre>
      <pre>{modified}</pre>
    </div>
  ),
  CodeViewer: ({ value }: { value: string }) => <pre>{value}</pre>,
}));

const V = (n: number, content: string, source = "user") => ({
  id: `v${n}`, number: n, source, projectId: null, createdAt: `2026-12-01T10:0${n}:00.000Z`, content,
});
const CODER: SkillDetail = {
  name: "coder", kind: "role", agent: "coder", isDefault: true, description: "Implements the app",
  latest: { id: "v2", number: 2, source: "user", projectId: null, createdAt: "2026-12-01T10:02:00.000Z" },
  content: "---\nname: coder\n---\n# Coder v2",
  versions: [V(2, "---\nname: coder\n---\n# Coder v2"), V(1, "---\nname: coder\n---\n# Coder v1", "seed")] as SkillDetail["versions"],
};
const SUMMARIES: SkillSummary[] = [
  { name: "coder", kind: "role", agent: "coder", isDefault: true, description: "", latest: CODER.latest },
  { name: "node-ts-stack", kind: "library", agent: null, isDefault: true, description: "", latest: { ...CODER.latest, id: "l1", number: 1 } },
];
const CODER_AGENT: AgentSettings = {
  agent: "coder", model: "claude-sonnet-5-5", maxTurns: 150, timeoutS: 2700,
  allowedTools: ["Read", "Write", "Bash"], librarySkills: ["node-ts-stack"],
  writePolicy: { allow: ["**"], deny: ["tests/**"] },
};

let handlers: Record<string, (body: unknown) => { status?: number; body: unknown }>;
let requests: { key: string; body: unknown }[];
beforeEach(() => {
  requests = [];
  handlers = {
    "GET /api/settings": () => ({ body: { settings: DEFAULT_SETTINGS, secrets: { anthropicApiKey: { set: true, masked: "x" }, claudeOauthToken: { set: false, masked: null } }, server: { dataDir: "/d", host: "127.0.0.1", port: 4310, hostIsLoopback: true } } }),
    "GET /api/docker/status": () => ({ body: { available: true, version: "29", workspaceImage: { name: "i", present: true }, build: { state: "idle", startedAt: null, finishedAt: null, error: null, logTail: [] } } }),
    "GET /api/projects": () => ({ body: [] }),
    "GET /api/skills": () => ({ body: SUMMARIES }),
    "GET /api/skills/coder": () => ({ body: CODER }),
    "GET /api/agents": () => ({ body: [CODER_AGENT] }),
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const key = `${init?.method ?? "GET"} ${String(input)}`;
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    requests.push({ key, body });
    const h = handlers[key];
    if (!h) return new Response(JSON.stringify({ error: "not_found", message: key }), { status: 404 });
    const r = h(body);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  });
});

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </QueryClientProvider>,
  );
}

describe("Skills page", () => {
  it("edits a skill and saves it as the next version", async () => {
    handlers["PUT /api/skills/coder"] = () => ({ body: { ...CODER, content: "edited", latest: { ...CODER.latest, id: "v3", number: 3 } } });
    renderAt("/skills");
    const source = await screen.findByLabelText("Skill source");
    expect(source).toHaveValue(CODER.content);
    fireEvent.change(source, { target: { value: "---\nname: coder\n---\n# Coder v3" } });
    expect(screen.getByText("UNSAVED")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save as v3" }));
    await waitFor(() => expect(requests.find((r) => r.key === "PUT /api/skills/coder")?.body).toEqual({ content: "---\nname: coder\n---\n# Coder v3" }));
  });

  it("shows validation details when the server rejects a save", async () => {
    handlers["PUT /api/skills/coder"] = () => ({ status: 400, body: { error: "invalid_skill", message: "invalid frontmatter", details: ['name must stay "coder" (renaming is not supported)'] } });
    renderAt("/skills");
    fireEvent.change(await screen.findByLabelText("Skill source"), { target: { value: "---\nname: other\n---\nx" } });
    await userEvent.click(screen.getByRole("button", { name: "Save as v3" }));
    expect(await screen.findByText(/invalid frontmatter: name must stay "coder"/)).toBeInTheDocument();
  });

  it("history: compares versions and restores an old one", async () => {
    handlers["POST /api/skills/coder/restore"] = () => ({ body: CODER });
    renderAt("/skills");
    await userEvent.click(await screen.findByRole("tab", { name: "History (2)" }));
    const diff = await screen.findByLabelText("Diff");
    expect(diff).toHaveTextContent("# Coder v1");
    expect(diff).toHaveTextContent("# Coder v2");
    expect(within(screen.getByLabelText("Versions")).getByText("CURRENT")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Restore v1" }));
    await waitFor(() => expect(requests.find((r) => r.key === "POST /api/skills/coder/restore")?.body).toEqual({ versionId: "v1" }));
  });

  it("imports a zip and reports the outcome", async () => {
    handlers["POST /api/skills/import"] = (b) => {
      expect(b).toEqual({ zipBase64: btoa("zip") });
      return { body: { created: ["a11y"], updated: ["coder"], unchanged: [], errors: [{ path: "x/SKILL.md", message: "bad" }] } };
    };
    renderAt("/skills");
    const file = new File(["zip"], "skills.zip", { type: "application/zip" });
    await userEvent.upload(await screen.findByLabelText("Skills zip to import"), file);
    expect(await screen.findByText(/1 new, 1 updated, 0 unchanged; 1 rejected \(x\/SKILL.md: bad\)/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Export zip" })).toHaveAttribute("href", "/api/skills/export");
  });
});

describe("Agents page", () => {
  it("edits tools, library skills and write policy; never offers WebFetch", async () => {
    handlers["PUT /api/agents/coder"] = (b) => ({ body: { agent: "coder", ...(b as object) } });
    renderAt("/agents");
    const card = await screen.findByRole("region", { name: "Coder" });
    expect(within(card).queryByRole("checkbox", { name: "WebFetch" })).not.toBeInTheDocument();
    await userEvent.click(within(card).getByRole("checkbox", { name: "Grep" }));
    await userEvent.click(within(card).getByRole("checkbox", { name: "Bash" })); // off
    const deny = within(card).getByLabelText("May not write");
    await userEvent.type(deny, "{End}{Enter}docs/SPEC.md");
    await userEvent.click(within(card).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(requests.find((r) => r.key === "PUT /api/agents/coder")?.body).toEqual({
        model: "claude-sonnet-5-5",
        maxTurns: 150,
        timeoutS: 2700,
        allowedTools: ["Read", "Write", "Grep"],
        librarySkills: ["node-ts-stack"],
        writePolicy: { allow: ["**"], deny: ["tests/**", "docs/SPEC.md"] },
      }),
    );
  });
});
