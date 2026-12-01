# ac2 — Agentic Coding Workflow

[![CI](https://github.com/rosszfej/agentic_coding/actions/workflows/ci.yml/badge.svg)](https://github.com/rosszfej/agentic_coding/actions/workflows/ci.yml)

A locally hosted web app where you chat with an Orchestrator agent that builds a project
through Specifier, Test Case Writer, Coder and Tester sub-agents. See [SPEC.md](SPEC.md).

![ac2 project workspace: chat, agent party, activity lanes and status panel](docs/design/ui-mockup.png)

**Status:** MVP milestones M1–M6 done. Create a project from an idea in the web UI; the Orchestrator plans,
delegates to sub-agents in per-project Docker containers, and asks for approval at the enabled
gates. The workspace shows live activity lanes, docs with REQ → AC → TC traceability, files and
git diffs, test results and a preview of the app. Skills are edited in the UI with immutable
versions, diff, restore, reset, per-project pins/copies and zip import/export; the Agents page sets
models, limits, tools, library skills and write policies. Runs queue behind global and
per-project caps; the API only answers to its own Host/Origin.

## Requirements
- Node.js ≥ 22
- pnpm 12 (`npx pnpm@12 …` works without a global install)
- Docker. Developed on **OrbStack** (macOS); its socket (`~/.orbstack/run/docker.sock`) is picked up
  automatically. Override with `AC2_DOCKER_SOCKET` or `DOCKER_HOST`.

## Start
```sh
./start.sh              # checks Node/Docker, installs and builds if needed, opens http://127.0.0.1:4310
./start.sh --dev        # dev mode with hot reload on http://127.0.0.1:5173
./start.sh --help       # all options
```
It also warns when the runner changed since the workspace image was built (then use
Settings → Build workspace image before starting a run). Ctrl+C stops ac2; projects, settings and
credentials stay in `~/ac2-data`.

## Develop
```sh
pnpm install
pnpm dev          # server on 127.0.0.1:4310 (tsx watch) + web on 127.0.0.1:5173 (Vite, proxies /api and /ws)
pnpm test         # vitest in every package
pnpm typecheck
pnpm test:e2e     # builds, then a Playwright smoke test against the production server (uses installed Chrome)
pnpm build && NODE_ENV=production pnpm start   # one process serving API + built UI on :4310
pnpm db:generate  # after editing apps/server/src/db/schema.ts: writes a new migration to apps/server/drizzle/
```

### CI (`.github/workflows/`)
- `ci.yml`: on every push to `master` and every PR — typecheck, unit tests and build on Node 22,
  plus the Playwright smoke test with Playwright's Chromium (traces uploaded on failure).
- `workspace-image.yml`: when `docker/`, the runner or the lockfile change — builds the workspace
  image and checks its tools and that the entrypoint refuses to start without the proxy.

### Running a sub-agent without the Orchestrator (M2 CLI)
Set a credential first (Settings page, or `PUT /api/settings`), then:
```sh
pnpm cli build-image                                   # or Settings → Build workspace image
pnpm cli new-project --name "Hello" --idea "A CLI that prints hello"
pnpm cli run --project hello --agent coder --kind build \
  --task "Create package.json and src/index.ts that prints hello, plus README.md"
pnpm cli list                                          # projects and their latest runs
```
Each run streams the agent's messages, tool calls and policy denials, then prints the Report.
The project folder (`~/ac2-data/projects/<slug>`) is a git repo with one commit per run.
The CLI starts its own ac2 proxy, so stop the server while using `cli run` / `cli new-project`.

### Guard rails (SPEC §12.1)
- **Credentials stay on the host.** A run gets a random per-run token and `ANTHROPIC_BASE_URL`
  pointing at the ac2 proxy, which swaps the token for the real credential; the token dies with the run.
- **Network:** the container entrypoint (root) installs iptables rules allowing only loopback and the
  proxy port, then drops to `ac2` with no capabilities. The proxy tunnels HTTPS only to the egress
  allowlist (Settings), authenticated per container. If the proxy is down, there is no network.
- **Writes:** PreToolUse hook + post-run check (also catches Bash writes and `.gitignore` tricks);
  `.claude/`, `CLAUDE.md`, `.mcp.json`, `.git/` are never writable; `.claude/` is rebuilt before every run.
- **No git on the host:** repo init and commits run via `docker exec` as `ac2`, hooks disabled.
- **API access:** every `/api` and `/ws` request must carry an accepted `Host`; an `Origin`, if
  present, must be the UI's; mutating requests must be `application/json`; no CORS headers. Other
  websites and the generated app's preview cannot drive ac2 through your browser.
- **Limits:** runs queue behind `maxConcurrentRuns` (global) and `maxParallelAgents` (per project);
  fix rounds, runs per chat message, timeouts and max turns are enforced by the server.

| Env var | Default | |
|---|---|---|
| `AC2_HOST` | `127.0.0.1` | Non-loopback values trigger a warning banner (there is no login) |
| `AC2_PORT` | `4310` | |
| `AC2_DATA_DIR` | `~/ac2-data` | `ac2.sqlite`, `secrets.json` (0600), `projects/` |
| `AC2_SKILLS_DIR` | `./skills` | Seeded into the DB on first start only |
| `AC2_DOCKER_SOCKET` | auto | OrbStack socket if present, else `/var/run/docker.sock` |
| `AC2_PROXY_PORT` | `4311` | ac2 proxy: the only thing a workspace container can reach |
| `AC2_PROXY_HOST` | `127.0.0.1` | Proxy listen address. OrbStack/Docker Desktop forward `host.docker.internal` to the host's loopback; on Linux set it to the docker bridge IP (e.g. `172.17.0.1`) |
| `AC2_PROXY_CONTAINER_HOST` | `host.docker.internal` | How containers address the proxy |
| `AC2_ALLOWED_HOSTS` | – | Extra accepted `Host` values (`host:port`, comma-separated), needed when `AC2_HOST` is not loopback |
| `AC2_DEV_UI_PORT` | `5173` | Vite dev server whose origin the API accepts outside production |
| `AC2_LOG_LEVEL` | `info` | |

## Layout
```
packages/shared   zod schemas + types shared by server, web and runner: domain enums,
                  settings, Report, RunRequest/NDJSON lines, WS events, API DTOs. Consumed from source via the
                  "source" export condition in dev/tests, from dist/ in production builds.
packages/runner   ac2-runner, bundled into the workspace image (one process per run):
  src/run.ts        query() → report extraction (+1 retry) → policy verification → commit
  src/toolGuard.ts  PreToolUse hook: write policy + Bash deny list (denials visible to the agent)
  src/writePolicy.ts, bashPolicy.ts, report.ts, git.ts   pure, unit-tested building blocks
docker/           workspace.Dockerfile (Node 22, git, pnpm, Playwright Chromium, runner + Agent SDK)
apps/server       Fastify API + WebSocket
  src/main.ts       HTTP server entry; src/cli.ts: developer CLI; both use src/bootstrap.ts
  src/app.ts        buildApp(ctx): pure composition, used by main and tests
  src/context.ts    AppContext: the explicit dependency container (no singletons)
  src/db/           Drizzle schema (SPEC §11) + migrator; migrations in apps/server/drizzle/
  src/secrets/      secrets.json store: atomic 0600 writes, masked status only
  src/llm/          credential env (exactly one credential var per run) + SDK connection test
  src/settings/     global settings (validated, defaults merged)
  src/skills/       SKILL.md parsing/validation; SkillStore (versions, restore, reset, project
                    overrides, zip import/export); SkillResolver picks the version for a run
  src/agents/       default agent settings + write policies (SPEC §5.3, §6.4)
  src/docker/       image build, per-project containers, docker exec of the runner
  src/projects/     project rows + folders (git init, .gitignore, docs/IDEA.md)
  src/runs/         RunService: queue → RunRequest → exec → persist/broadcast NDJSON → final report;
                    RunQueue: FIFO with global and per-project caps
  src/http/guard.ts Host / Origin / JSON checks for /api and /ws
  src/orchestrator/ OrchestratorHost (one SDK session per project, no built-in tools, queued
                    turns, streaming), ac2Tools (delegate, gates, phases, read-only files: all
                    limits enforced here), mcp.ts (in-process MCP adapter), projectState
  src/approvals/    GateManager: disabled gates auto-approve; enabled ones block until the user decides
  src/chat/, src/files/   message history; realpath-checked read-only project file access
  src/git/          read-only git views (log, commit files, per-file before/after), run in the container
  src/docs/         traceability parser for SPEC.md / TEST_PLAN.md / test-run-<n>.json
  src/preview/      `pnpm dev` in its own process group inside the container; status never starts it
  src/events/       in-process event bus feeding /ws
  src/http/         routes, WS endpoint, error mapping to the shared ApiError
apps/web          React + Vite + TanStack Query + react-router
  src/lib/api.ts    typed fetch; every response is validated with the shared schema
  src/features/     projects (list, workspace: chat, agent party, status; centre tabs Activity,
                    Docs, Files, Tests, Preview) and settings
  src/lib/monaco.tsx  Monaco bundled locally (offline), loaded lazily for the file viewer / diffs
  src/lib/ws.ts     one reconnecting WebSocket; useProjectLive applies events to the query cache
  src/components/   app bar, UI primitives and pixel elements (sprites, stage map, hearts) per DESIGN.md
skills/           default skills (seed data)
e2e/              Playwright smoke test of ac2 itself (production build, throwaway data dir)
```

## License

[MIT](LICENSE) © 2026 jot and Mihályi Szabolcs. You may use, change and redistribute the code, including commercially, as long as every copy keeps the copyright notice with the authors' names and the licence text.
