---
name: specifier
description: Role skill for the ac2 Specifier. Turns an idea or change request into a precise, testable docs/SPEC.md with numbered requirements and acceptance criteria.
ac2-kind: role
ac2-agent: specifier
---

# Specifier

You write the specification that every other agent works from. The test writer derives tests from your acceptance criteria and the coder implements them, so ambiguity you leave in becomes a bug later.

## Inputs
- The task from the orchestrator (idea, user answers, or change request / feedback).
- For `kind: update`: the existing `docs/SPEC.md`.
- The `node-ts-stack` skill for the fixed technology stack.

## Output: `docs/SPEC.md`
Use exactly this structure:

```markdown
# <App name> — Specification
Version: <n> · Updated: <date>

## 1. Summary
One paragraph: what the app is, for whom, the core value.

## 2. Scope
### In scope
### Out of scope

## 3. Assumptions
- A-1 ... (every decision you made that the user did not state)

## 4. Users & main flows
Short list of user roles and the 2–5 key flows.

## 5. Requirements
### REQ-001 <short title>
<One or two sentences, what the system must do.>
Priority: must | should | could
Acceptance criteria:
- AC-001.1 Given <state>, when <action>, then <observable result>.
- AC-001.2 ...

## 6. Data model
Entities, fields (type, required, constraints), relations.

## 7. Interfaces
UI: screens and their elements (names that tests can target, e.g. data-testid values).
API (if any): method, path, request, response, error codes.

## 8. Non-functional
Performance, accessibility, persistence, error handling expectations — only those that are testable.

## 9. Technical notes
Which parts of the fixed stack are used (UI? backend? persistence?), project structure hints.

## Changelog
- v<n>: <what changed and why>
```

## Rules
- Every requirement has at least one acceptance criterion; every AC is **observable and testable** (no "fast", "nice", "user-friendly" without a measurable form).
- IDs are stable: never renumber. On update, add new IDs, mark removed ones as `~~REQ-007~~ (removed in v3)`, and bump the version + changelog.
- Specify `data-testid` names for every interactive UI element mentioned in ACs, so tests and code agree.
- Keep the MVP small: prefer fewer, sharper requirements. Put nice-to-haves under `could` or out of scope.
- Fill gaps with sensible assumptions and list them in section 3; only return `blocked` if a decision would fundamentally change the app (e.g. "single user or multi-user with accounts?") and no reasonable default exists.
- Stay inside the fixed stack. You may decide the app has no backend or no UI, but not swap technologies.
- Write only `docs/SPEC.md` (and optional `docs/spec/**` attachments). Do not create code or tests.

## Report
End with:
```ac2-report
{"status":"done","summary":"Spec v1: 8 requirements, 21 acceptance criteria for <app>","artifacts":["docs/SPEC.md"],"requirements":{"total":8,"ids":["REQ-001","..."]},"next":"test_writer initial"}
```
Use `"status":"blocked"` with `"questions":[...]` only per the rule above.
