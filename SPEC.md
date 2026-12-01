# ac2 — Agentic Coding Workflow · Specification

Version: 0.1 (draft) · Date: 2026-12-01 · Status: ready for implementation

---

## 1. Purpose

ac2 is a locally hosted web application where the user chats with an **Orchestrator** agent. From an idea typed into the chat, the Orchestrator creates a new software project and has it built by specialised sub-agents:

| Agent | Responsibility |
|---|---|
| **Orchestrator** | Talks to the user, plans, decides dynamically which agent to call and when, enforces gates and limits, reports status |
| **Specifier** | Turns the idea into a precise, testable specification |
| **Test Case Writer** | Writes test cases (Given/When/Then) and the executable tests *before* the code (TDD) |
| **Coder** | Implements the application until the tests pass |
| **Tester** | Runs all tests (unit + browser E2E), explores the app, files structured bug reports |

Every agent's behaviour is defined by a **skill** (`SKILL.md`). Default skills ship in `skills/`; the user can edit them in the web UI.

### 1.1 Goals
- Idea → working, tested app with minimal user interaction.
- Predictable, safe operation: agents run only inside a per-project Docker container; hard limits are enforced by the server, not by prompts.
- Full transparency: the user can watch every agent live (messages, tool calls, file changes, test results).
- Everything that shapes agent behaviour (skills, models, tool permissions, gates, limits) is editable from the UI.

### 1.2 Non-goals (MVP)
- No authentication / multi-user (single local user).
- No cost tracking or budgets.
- No notifications (email, chat, push).
- No automatic GitHub push, no deployment of generated apps.
- No non-Claude model providers.
- Generated apps use one fixed stack (see §7).

---

## 2. Glossary

| Term | Meaning |
|---|---|
| Project | One generated application: its folder, git repo, container, chat and history |
| Run | One execution of one agent on one task (an Agent SDK `query()` call) |
| Delegation | The Orchestrator handing a task to a sub-agent (creates a Run) |
| Gate | A point where the Orchestrator must get user approval, if the gate is enabled |
| Fix round | A Coder delegation of kind `fix` (after a failed test run) |
| Role skill | The SKILL.md defining an agent's role; injected as its system prompt |
| Library skill | An extra SKILL.md an agent may load on demand (e.g. stack conventions) |
| Report | The structured JSON block every sub-agent returns at the end of a run |

---

## 3. Technology

### 3.1 ac2 itself
- Runtime: **Node.js 22 LTS**, **TypeScript** (strict) everywhere.
- Monorepo: **pnpm workspaces**.
- Server: **Fastify** + `@fastify/websocket`; validation with **zod**.
- DB: **SQLite** via `better-sqlite3` + **Drizzle ORM** (migrations checked in).
- Docker control: **dockerode**.
- LLM: **Claude Agent SDK** (`@anthropic-ai/claude-agent-sdk`, TypeScript).
- Frontend: **React + Vite + TypeScript**, Tailwind CSS, TanStack Query, Monaco editor (skills, file viewer, diffs), react-markdown.
- UI language: **English**. All agent-produced docs and code: **English**.
- Tests for ac2 itself: Vitest (server + web), Playwright (a smoke E2E).

### 3.2 Repository layout (ac2)
```
ac2/
├─ apps/
│  ├─ server/            Fastify API, WS, orchestrator host, docker + run manager
│  └─ web/               React UI
├─ packages/
│  ├─ shared/            zod schemas, event + report types shared by server/web/runner
│  └─ runner/            ac2-runner: executes one sub-agent run inside a workspace container
├─ docker/
│  └─ workspace.Dockerfile
├─ skills/               default skills (seed data, see §6)
├─ SPEC.md
└─ package.json
```

### 3.3 Data directory
All runtime data lives in `AC2_DATA_DIR` (default `~/ac2-data`):
```
~/ac2-data/
├─ ac2.sqlite
├─ secrets.json          (mode 0600) credentials, see §8
└─ projects/<slug>/      one folder per project = the generated app's git repo
```

---

## 4. Architecture

```
 Browser (React UI)
     │  REST + WebSocket (127.0.0.1:4310)
 ┌───▼──────────────────────────────────────────────┐
 │ ac2 server (host)                                 │
 │  • Orchestrator session (Agent SDK, host process, │
 │    NO filesystem/bash tools, only ac2 MCP tools)  │
 │  • Run manager (queue, parallelism, limits)       │
 │  • Gate manager, Skill store, Settings            │
 │  • Event bus → SQLite + WebSocket                 │
 └───┬──────────────────────────────────────────────┘
     │ dockerode: create/start container, docker exec
 ┌───▼──────────────────────────────────────────────┐
 │ Workspace container  ac2-ws-<projectId>           │
 │  image: ac2-workspace (Node 22, git, Playwright   │
 │         + Chromium, ac2-runner, Agent SDK)        │
 │  /workspace  ← bind mount of projects/<slug>      │
 │  ac2-runner  (one process per Run, NDJSON stdout) │
 └──────────────────────────────────────────────────┘
```

### 4.1 Orchestrator
- One long-lived Agent SDK session per project, running **in the server process** on the host.
- The session id is stored in the DB; every user chat message resumes it (`resume: sessionId`).
- Built-in tools are **disabled** (no Read/Write/Bash on the host). It gets only an in-process MCP server `ac2` (created with `createSdkMcpServer`) exposing the tools in §4.2.
- System prompt = the `orchestrator` role skill + a generated "project state" header (phase, gates, limits, fix rounds used, last test summary).

### 4.2 Orchestrator tools (MCP server `ac2`)
All tools are implemented by the server; limits are enforced here.

| Tool | Input | Behaviour |
|---|---|---|
| `delegate` | `{ agent: "specifier"\|"test_writer"\|"coder"\|"tester", kind: "initial"\|"update"\|"build"\|"fix"\|"verify", task: string, files?: string[] }` | Starts one Run, **blocks until it ends**, returns the agent's Report (§5.4). For `kind:"fix"` the fix-round counter is checked first; if the limit is reached it returns `{ status:"limit_reached" }` without running. |
| `delegate_parallel` | `{ tasks: DelegateInput[] }` (max = `maxParallelAgents`) | Runs tasks concurrently, returns all Reports. Rejected if two tasks declare overlapping `files` write scopes. |
| `request_approval` | `{ gate: "spec"\|"test_plan"\|"fix_round"\|"final", summary: string, files?: string[] }` | If the gate is disabled for the project → returns `{ approved:true, auto:true }` immediately. Otherwise shows an approval card in the chat and blocks until the user clicks **Approve** or **Request changes** (with feedback text) → returns `{ approved, feedback }`. |
| `set_phase` | `{ phase: Phase, note?: string }` | Updates the status panel. Phases: `idea, specifying, test_planning, building, verifying, fixing, awaiting_user, done, stopped`. |
| `get_project_state` | `{}` | Returns phase, gate settings, fix rounds used/max, runs summary, last test report summary, open bug ids. |
| `list_files` | `{ path?: string }` | Read-only listing inside the project folder (no `node_modules`, `.git`). |
| `read_file` | `{ path: string, maxBytes?: number }` | Read-only, path must resolve inside the project folder. |

The Orchestrator **cannot** write files or run commands. Everything that changes the project goes through a sub-agent.

### 4.3 Sub-agent runs (ac2-runner)
1. Run manager builds a `RunRequest` (zod schema in `packages/shared`): agent, kind, task text, role skill content, attached library skills, model, maxTurns, allowedTools, write policy, timeout, credentials mode.
2. Before the run, the server materialises attached library skills into `/workspace/.claude/skills/<name>/SKILL.md` (that path is in the generated project's `.gitignore`).
3. Server starts `docker exec ac2-ws-<id> node /opt/ac2-runner/index.js`, writes the `RunRequest` JSON to stdin. Credentials are passed as exec env vars, never written to disk in the container.
4. Runner calls `query()` with:
   - `cwd: "/workspace"`
   - `systemPrompt: { type: "preset", preset: "claude_code", append: <role skill body> }`
   - `settingSources: ["project"]` (so library skills are discoverable)
   - `model`, `maxTurns`, `allowedTools` from agent settings
   - `permissionMode: "acceptEdits"` plus a `PreToolUse` hook / `canUseTool` callback enforcing the **write policy** (§5.3).
5. Runner streams every SDK message as one NDJSON line on stdout (`{type, runId, ts, payload}`); the server stores them (`run_events`) and forwards them over WebSocket.
6. At the end the runner extracts the fenced ` ```ac2-report ` block from the final assistant message, validates it (zod). If missing/invalid it does **one** follow-up turn asking the agent to output a valid report; if still invalid → Report `{status:"failed", summary:"invalid report"}`.
7. On success the runner commits: `git add -A && git commit -m "[<agent>] <report.summary first line>"` (author `ac2-<agent>`). The commit hash is stored with the run.
8. Timeout (default 30 min) or user **Stop** → server kills the exec; Report `{status:"failed", summary:"stopped|timeout"}`.

### 4.4 Workspace container
- Created when the project is created; started on demand; stopped after 30 min idle.
- Image `ac2-workspace` built from `docker/workspace.Dockerfile`: Node 22, pnpm, git, Playwright with Chromium + system deps, the runner, the Agent SDK.
- Mounts: **only** `projects/<slug>` → `/workspace`. No docker socket, no host home.
- Runs as non-root user `ac2` (uid matched to host user to keep file ownership sane).
- Limits (configurable): 2 CPUs, 4 GB RAM, pids 512.
- Network: on (npm install needs it).
- Preview: container port 5173 (and 3000) published to a free host port on 127.0.0.1; the UI shows it in an iframe.

### 4.5 Concurrency
- Multiple projects may run at the same time.
- Global cap `maxConcurrentRuns` (default 4) across all projects; per-project cap `maxParallelAgents` (default 3). Excess runs queue (FIFO) and the UI shows them as *queued*.

---

## 5. Workflow

### 5.1 Dynamic orchestration
There is no hard-coded pipeline. The Orchestrator decides which agent to call and when, guided by its skill. The **typical** flow:

```
idea → Specifier(initial) → [gate: spec] → Coder(build: scaffold only)
     → Test Case Writer(initial) → [gate: test_plan]
     → Coder(build) (possibly parallel) → Tester(verify)
     → if failures: [gate: fix_round] → Coder(fix) → Tester(verify) … (≤ max fix rounds)
     → [gate: final] → done
```
The scaffold step comes before the tests so the Test Case Writer can run them and confirm they fail for the right reason. Parallel Coders run only their own unit tests; the full gate (incl. E2E on port 3000) is run by one agent at a time. "Done" means the latest Tester report has 0 failed tests and no open blocker/major bug.
Change requests from the user later in the chat follow the same pattern with `kind:"update"`: Specifier updates the spec → Test Case Writer adds/changes tests → Coder → Tester.

### 5.2 Gates (checkboxes)
Per project, set in the *New project* dialog and editable later in the project's settings drawer. Defaults come from global settings.

| Gate | Default | When |
|---|---|---|
| `spec` | ☑ on | After the spec is written/updated |
| `test_plan` | ☐ off | After the test plan + tests are written |
| `fix_round` | ☐ off | Before each fix round |
| `final` | ☑ on | Before declaring the project done |

Fix-round limit: **5** by default (global setting, per-project override). When reached, the Orchestrator must stop and ask the user; the UI shows a **"Allow N more fix rounds"** button which raises the project's limit.

### 5.3 Write policy (enforced by the runner)
Glob allow-lists per agent; any `Write`/`Edit`/`MultiEdit`/`NotebookEdit` outside them is denied with a message the agent can see. `Bash` is allowed for all sub-agents (it runs inside the container); Bash commands are additionally checked against a deny list (`git push`, `git reset --hard`, `rm -rf /`, `rm -rf .git`, `curl … | sh`) and are logged.

| Agent | May write | May not write |
|---|---|---|
| Specifier | `docs/SPEC.md`, `docs/spec/**` | everything else |
| Test Case Writer | `docs/TEST_PLAN.md`, `tests/**`, `playwright.config.ts`, `vitest.config.ts` | `src/**`, `docs/SPEC.md` |
| Coder | everything except the right column | `tests/**`, `docs/SPEC.md`, `docs/TEST_PLAN.md`, `docs/reports/**` |
| Tester | `docs/reports/**` | everything else |

The glob allow-lists cover the edit tools only; a Bash command can still write anywhere in `/workspace`. As a second line of defence the Tester checks on every run that `tests/**` and `docs/TEST_PLAN.md` were only committed by `ac2-test_writer`.

Paths outside `/workspace` (e.g. `/tmp` for scratch scripts) are writable for all sub-agents; they are not persisted.

The defaults are editable on the Agents page.

### 5.4 Report schema (all sub-agents)
The final message of every run must end with:

````
```ac2-report
{ ...json... }
```
````

```ts
type Report = {
  status: "done" | "blocked" | "failed";
  summary: string;               // 1–3 sentences, first line used as commit message
  artifacts: string[];           // paths created/changed
  questions?: string[];          // things only the user can decide (status "blocked")
  next?: string;                 // suggestion for the orchestrator
  // agent specific:
  requirements?: { total: number; ids: string[] };              // specifier
  tests?: { cases: number; files: string[]; red: boolean };     // test_writer
  implemented?: string[];        // requirement ids             // coder
  testRequestChanges?: { testId: string; reason: string }[];    // coder: tests it believes are wrong
  results?: { passed: number; failed: number; skipped: number;
              bugs: { id: string; testId?: string; severity: "blocker"|"major"|"minor";
                      title: string; steps: string; expected: string; actual: string }[] }; // tester
};
```

### 5.5 Project artefacts (inside the generated project)
```
docs/SPEC.md                 requirements REQ-xxx with acceptance criteria AC-xxx.y
docs/TEST_PLAN.md            test cases TC-xxx (Given/When/Then) → mapped to AC ids
docs/reports/test-run-<n>.md human readable test report
docs/reports/test-run-<n>.json machine readable (same shape as Report.results)
tests/unit/**, tests/e2e/**
src/**
README.md                    how to install, run, test
```

---

## 6. Skills

### 6.1 Format
Anthropic Agent Skills format: a folder with `SKILL.md` = YAML frontmatter (`name`, `description`) + Markdown body. ac2 adds optional frontmatter keys:
```yaml
---
name: coder
description: ...
ac2-kind: role            # role | library
ac2-agent: coder          # for role skills
---
```

### 6.2 Default skills (this repo)
| Skill | Kind |
|---|---|
| `skills/orchestrator/SKILL.md` | role |
| `skills/specifier/SKILL.md` | role |
| `skills/test-case-writer/SKILL.md` | role |
| `skills/coder/SKILL.md` | role |
| `skills/tester/SKILL.md` | role |
| `skills/node-ts-stack/SKILL.md` | library (attached to all four sub-agents by default) |

### 6.3 Storage and editing
- On first start the server seeds the DB from `skills/`. After that the DB is the source of truth.
- Each save creates a new **version** (immutable). The UI shows the history, a diff between any two versions, and **Restore**.
- **Reset to default** reloads the shipped file as a new version.
- **Per-project override**: a project can pin a different version or hold its own edited copy of any skill; otherwise it uses the latest global version at run time.
- Users can create new library skills and attach them to agents.
- Validation on save: frontmatter parses, `name` unique and kebab-case, `description` ≤ 1024 chars, body non-empty.
- Export/import: download all skills as a zip of folders in the same format; import a zip.
- The version id used is recorded on every run (reproducibility).

### 6.4 Agent settings (separate from skill text, editable on the Agents page)
| Setting | Orchestrator | Specifier | Test Case Writer | Coder | Tester |
|---|---|---|---|---|---|
| Model (default) | `claude-opus-5-5` | `claude-opus-5-5` | `claude-sonnet-5-5` | `claude-sonnet-5-5` | `claude-sonnet-5-5` |
| Max turns | 40 per user message | 60 | 80 | 150 | 80 |
| Timeout | – | 20 min | 30 min | 45 min | 30 min |
| Allowed tools | ac2 MCP only | Read, Write, Edit, Glob, Grep, WebSearch, WebFetch | Read, Write, Edit, Glob, Grep, Bash | Read, Write, Edit, MultiEdit, Glob, Grep, Bash | Read, Write, Glob, Grep, Bash |
| Library skills | – | node-ts-stack | node-ts-stack | node-ts-stack | node-ts-stack |
| Write policy | – | §5.3 | §5.3 | §5.3 | §5.3 |

Model ids are a free-text field with a dropdown of known models.

---

## 7. Generated app stack (fixed)
- Node.js 22, TypeScript strict, pnpm.
- Web UI (if the app needs one): React + Vite.
- Backend (if needed): Fastify; persistence: SQLite (better-sqlite3).
- Unit/integration tests: **Vitest**. E2E: **Playwright** (Chromium).
- Standard scripts every project must have: `dev`, `build`, `start`, `test` (unit), `test:e2e`, `lint`, `typecheck`.
- The Specifier may narrow the stack (e.g. CLI app without UI) but not replace it.

---

## 8. LLM access (selectable in Settings)

| Mode | How | Notes |
|---|---|---|
| **API key** | User pastes an Anthropic API key; passed as `ANTHROPIC_API_KEY` | Pay-as-you-go via Claude Console |
| **Claude subscription** | User runs `claude setup-token` once on the host and pastes the token; passed as `CLAUDE_CODE_OAUTH_TOKEN` | Usage draws from the user's own plan limits. **Personal use only:** Anthropic does not allow offering claude.ai login to other users of a product, so this mode must never be exposed to anyone but the owner. |

- Only one mode is active at a time; the switch applies to new runs.
- Exactly one credential env var is set per run (the other is explicitly unset).
- Secrets stored in `secrets.json` (0600); the UI only shows a masked value; **Test connection** button runs a tiny `query()` and shows OK / error.

---

## 9. Web UI

Bound to `127.0.0.1:4310` by default (`AC2_HOST`, `AC2_PORT`). No login. Desktop-first, usable on a tablet.

### 9.1 Pages
1. **Projects** — cards: name, phase, fix rounds x/y, last activity, running indicator. **New project** dialog: name, idea (multi-line), gate checkboxes, fix-round limit.
2. **Project workspace** (3 columns)
   - **Left — Chat** with the Orchestrator (streaming). Approval cards inline with **Approve** / **Request changes** (+ text). Run cards (agent, kind, status, duration, link to activity).
   - **Center — tabs**
     - *Activity*: live timeline, one lane per concurrent run; expandable tool calls (input/output), denied writes highlighted, queued runs shown.
     - *Docs*: rendered SPEC.md, TEST_PLAN.md, reports, with requirement ↔ test-case ↔ result traceability (REQ → AC → TC → pass/fail).
     - *Files*: tree + Monaco read-only viewer; git log; diff per commit.
     - *Tests*: latest run (passed/failed/skipped), bug list, history chart per run.
     - *Preview*: Start/Stop dev server in the container, iframe + "open in new tab".
   - **Right — Status**: phase, active/queued runs, fix rounds used/limit, gate toggles, **Stop all**, **Allow more fix rounds**, container status.
3. **Skills** — list (role/library, last edited), Monaco editor with Markdown preview, frontmatter validation, version history + diff + restore, reset to default, new library skill, import/export.
4. **Agents** — per-agent settings table (§6.4), attached library skills, write-policy globs.
5. **Settings** — LLM mode + credentials + test connection, global gate defaults, fix-round limit, concurrency limits, container CPU/RAM, data dir (read-only display), Docker status + **Build workspace image** button.

### 9.2 Live updates
WebSocket `/ws`, client subscribes per project. Event types (zod in `packages/shared`):
`chat.delta`, `chat.message`, `run.queued`, `run.started`, `run.event`, `run.finished`, `approval.requested`, `approval.resolved`, `phase.changed`, `files.changed`, `test.report`, `container.status`, `error`.
On reconnect the client re-fetches state via REST (events are persisted, so nothing is lost).

---

## 10. REST API (prefix `/api`)
```
GET    /projects                      POST /projects            {name, idea, gates, maxFixRounds}
GET    /projects/:id                  PATCH /projects/:id       {gates, maxFixRounds, name}
DELETE /projects/:id                  (container removed; folder kept unless ?purge=true)
POST   /projects/:id/messages         {text}        → orchestrator turn
POST   /projects/:id/approvals/:aid   {approved, feedback?}
POST   /projects/:id/stop             stop all runs + orchestrator turn
POST   /projects/:id/fix-rounds       {add: number}
GET    /projects/:id/runs             GET /runs/:runId/events
GET    /projects/:id/files?path=      GET /projects/:id/file?path=
GET    /projects/:id/git/log          GET /projects/:id/git/diff?commit=
POST   /projects/:id/preview/start    POST /projects/:id/preview/stop
GET    /skills                        POST /skills
GET    /skills/:name                  PUT  /skills/:name        {content} → new version
GET    /skills/:name/versions         POST /skills/:name/restore {versionId}
POST   /skills/:name/reset            GET  /skills/export        POST /skills/import
GET    /agents                        PUT  /agents/:agent
GET    /settings                      PUT  /settings            POST /settings/test-connection
GET    /docker/status                 POST /docker/build-image
```

---

## 11. Data model (SQLite)
```
projects(id, slug, name, idea, phase, gates_json, max_fix_rounds, fix_rounds_used,
         orchestrator_session_id, container_id, preview_port, created_at, updated_at)
messages(id, project_id, role[user|assistant|system], content, created_at)
runs(id, project_id, agent, kind, task, status[queued|running|done|blocked|failed|stopped],
     model, skill_version_id, report_json, commit_sha, started_at, finished_at)
run_events(id, run_id, seq, type, payload_json, ts)
approvals(id, project_id, gate, summary, files_json, status[pending|approved|changes_requested],
          feedback, created_at, resolved_at)
skills(id, name, kind, agent, is_default, created_at)
skill_versions(id, skill_id, content, source[seed|user|reset|import], created_at)
project_skill_overrides(project_id, skill_id, skill_version_id)
agent_settings(agent, model, max_turns, timeout_s, allowed_tools_json,
               library_skills_json, write_policy_json)
settings(key, value_json)
```

---

## 12. Safety & predictability
- Sub-agents never run on the host; the Orchestrator has no write/exec tools.
- Limits enforced in code: fix rounds, parallelism, timeouts, max turns, write policy, Bash deny list.
- Every run is a git commit → any state can be inspected and reverted manually.
- Server binds to localhost only by default; a warning banner appears if `AC2_HOST` is not a loopback address (there is no login).
- Path traversal checks on all file APIs (`realpath` must stay inside the project folder).
- Credentials never logged, never sent to the browser unmasked, never written into the workspace.
- On server restart: runs that were `running` become `failed (server restart)`; pending approvals stay pending; the Orchestrator is told on the next turn.

---

## 13. Build milestones (for the implementing agent)
1. **M1 Skeleton** — monorepo, Fastify + SQLite + Drizzle, React shell, settings page, secrets, test connection.
2. **M2 Containers & runner** — workspace image, project creation (folder, git init, container), ac2-runner with NDJSON streaming, write policy, report extraction, commits. CLI test: run the Coder on a dummy task.
3. **M3 Orchestrator** — session + resume, ac2 MCP tools, gates, fix-round enforcement, chat UI with streaming and approval cards.
4. **M4 Observability** — activity lanes, docs/traceability, files + git diff, tests tab, preview.
5. **M5 Skills & agents UI** — editor, versions, diff, restore, reset, overrides, import/export, agents page.
6. **M6 Hardening** — parallel runs + queue, stop/timeout, restart recovery, ac2's own tests.

## 14. Acceptance criteria (ac2 MVP)
- AC1: Entering the idea *"A todo list web app with add, complete, delete and filter"* with default gates produces, after approving the spec and the final gate, a project whose `pnpm test` and `pnpm test:e2e` pass inside the container.
- AC2: With all gates unchecked the same idea completes with zero user clicks.
- AC3: A sub-agent attempting to write outside its write policy is denied, and the denial is visible in the Activity tab.
- AC4: After 5 failed fix rounds no further `fix` delegation runs until the user clicks "Allow more fix rounds".
- AC5: Editing the Coder skill in the UI and starting a new run uses the new version (visible on the run card); restoring the old version works.
- AC6: Switching LLM mode between API key and subscription works without a restart; Test connection reports success for both.
- AC7: Two projects can run at the same time; Stop all on one does not affect the other.
- AC8: Reloading the browser mid-run shows the full history and continues streaming.

## 15. Open points (decide later)
- Should the Orchestrator be able to roll back to an earlier commit (via a sub-agent) on user request?
- Optional network-off mode for containers after dependencies are installed.
- Template/starter repo for generated projects to save tokens on scaffolding.
