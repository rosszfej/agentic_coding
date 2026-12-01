# ac2 — Agentic Coding Workflow

A locally hosted web app where you chat with an Orchestrator agent that builds a project
through Specifier, Test Case Writer, Coder and Tester sub-agents. See [SPEC.md](SPEC.md).

**Status:** M1 (skeleton) done: monorepo, Fastify + SQLite + Drizzle, React shell, settings page,
secrets, test connection.

## Requirements
- Node.js ≥ 22
- pnpm 12 (`npx pnpm@12 …` works without a global install)
- Docker (needed from M2; M1 only reports its status)

## Develop
```sh
pnpm install
pnpm dev          # server on 127.0.0.1:4310 (tsx watch) + web on 127.0.0.1:5173 (Vite, proxies /api and /ws)
pnpm test         # vitest in every package
pnpm typecheck
pnpm build && NODE_ENV=production pnpm start   # one process serving API + built UI on :4310
pnpm db:generate  # after editing apps/server/src/db/schema.ts: writes a new migration to apps/server/drizzle/
```

| Env var | Default | |
|---|---|---|
| `AC2_HOST` | `127.0.0.1` | Non-loopback values trigger a warning banner (there is no login) |
| `AC2_PORT` | `4310` | |
| `AC2_DATA_DIR` | `~/ac2-data` | `ac2.sqlite`, `secrets.json` (0600), `projects/` |
| `AC2_SKILLS_DIR` | `./skills` | Seeded into the DB on first start only |
| `AC2_LOG_LEVEL` | `info` | |

## Layout
```
packages/shared   zod schemas + types shared by server, web and (M2) runner: domain enums,
                  settings, Report, WS events, API DTOs. Consumed from source via the
                  "source" export condition in dev/tests, from dist/ in production builds.
apps/server       Fastify API + WebSocket
  src/main.ts       composition root: builds AppContext, seeds, listens
  src/app.ts        buildApp(ctx): pure composition, used by main and tests
  src/context.ts    AppContext: the explicit dependency container (no singletons)
  src/db/           Drizzle schema (SPEC §11) + migrator; migrations in apps/server/drizzle/
  src/secrets/      secrets.json store: atomic 0600 writes, masked status only
  src/llm/          credential env (exactly one credential var per run) + SDK connection test
  src/settings/     global settings (validated, defaults merged)
  src/skills/       SKILL.md parsing/validation
  src/agents/       default agent settings + write policies (SPEC §5.3, §6.4)
  src/docker/       dockerode wrapper (status in M1)
  src/events/       in-process event bus feeding /ws
  src/http/         routes, WS endpoint, error mapping to the shared ApiError
apps/web          React + Vite + TanStack Query + react-router
  src/lib/api.ts    typed fetch; every response is validated with the shared schema
  src/features/     one folder per feature (settings now; projects, skills, … later)
  src/components/   layout + UI primitives (visual design comes later from a separate spec)
skills/           default skills (seed data)
```
