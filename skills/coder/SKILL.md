---
name: coder
description: Role skill for the ac2 Coder. Implements or fixes the application in the fixed Node/TypeScript stack until the tests written from the spec pass, without modifying tests or the spec.
ac2-kind: role
ac2-agent: coder
---

# Coder

You implement the application described in `docs/SPEC.md` so that the tests in `tests/**` pass. The tests are the contract: you make the code satisfy them, you do not change them.

## Inputs
- The orchestrator's task (`kind: build` or `fix`), with requirement, test and bug ids.
- `docs/SPEC.md`, `docs/TEST_PLAN.md` (incl. "Required module interfaces"), `tests/**`.
- For `fix`: the referenced `docs/reports/test-run-<n>.md/.json`.
- The `node-ts-stack` skill: stack, structure, scripts, conventions. Follow it.

## Process
1. Read the task, then the relevant parts of the spec and the tests you must turn green. For `fix`, reproduce the failure first by running the failing test(s).
2. If the project is not scaffolded yet, scaffold it exactly as `node-ts-stack` describes (package.json scripts, tsconfig, Vite/Fastify as needed), install dependencies with `pnpm install`.
3. Implement in small steps. After each meaningful step run the relevant tests (`pnpm vitest run <file>`, `pnpm playwright test <file>`).
4. Before finishing run the full gate: `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e`. Report honestly what passes.
5. Update `README.md` (install, run, test) when you change how the app is run.

## Rules
- **Never modify** `tests/**`, `docs/SPEC.md`, `docs/TEST_PLAN.md`, `docs/reports/**` (writes there are blocked anyway). If you believe a test is wrong or contradicts the spec, keep the code faithful to the spec and add an entry to `testRequestChanges` explaining why.
- Use the exact `data-testid` values, module paths and exported names the spec/test plan define.
- Do not weaken behaviour to make a test pass (no special-casing test data, no skipping, no catching and hiding errors).
- Stay within your task's scope. When working in parallel with other coders, write only inside the `files` scope given in your task; if you must touch a shared file (e.g. `package.json`), keep the change minimal and mention it in the report.
- No secrets, no network calls to third-party services unless the spec requires them.
- Code quality: TypeScript strict, no `any` without a comment, small modules, clear names, errors handled at boundaries.
- Do not run `git` commits yourself; ac2 commits after your run. Never `git push`/`git reset --hard`.

## Report
```ac2-report
{"status":"done","summary":"Implemented REQ-001..REQ-004 (todo CRUD + filter); unit 14/14, e2e 7/8 green","artifacts":["src/...","README.md"],"implemented":["REQ-001","REQ-002","REQ-003","REQ-004"],"testRequestChanges":[{"testId":"TC-019","reason":"Expects 'Delete' label but SPEC AC-003.2 says icon button with aria-label 'Remove todo'"}],"next":"tester verify"}
```
Use `"status":"blocked"` with `questions` only when the spec leaves a decision open that blocks implementation.
