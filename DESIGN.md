# ac2 — Design Specification

Version: 0.2 (draft) · Date: 2026-12-01 · Companion to `SPEC.md` §9 (Web UI)

Style: **retro, big pixel art** — the workspace reads like an 8-bit game screen.

Interactive mockup of the project workspace: https://claude.ai/artifact/WxLyjKCQoScuJS2jqnsLzE#artboard-IdeaC (private until shared)

---

## 1. Principles

1. **Graphic, not decorative.** Every pixel-art element carries state: sprites show who is working, the stage map shows the phase, hearts show fix rounds left.
2. **Words back every picture.** Status is always also a word or number (`RUNNING`, `3 OF 5`); colour or a sprite alone never carries meaning.
3. **Hard pixels only.** One pixel unit = 4 px. No radius, no gradients, no blur, no anti-aliased shapes.
4. **Content stays readable.** Logs, docs, code (Monaco) and the Preview iframe are plain; the pixel styling is the frame around them.

## 2. Colour

![Palette](docs/design/palette.svg)

Implement as CSS custom properties on `:root`, mapped into the Tailwind theme. Single dark theme; no light mode in the MVP.

| Token | Value | Role |
|---|---|---|
| `--bg` | `#1A1C2C` | page ground |
| `--panel` | `#29366F` | chat and status panels |
| `--panel-2` | `#333C57` | app bar, agent party |
| `--void` | `#0F101B` | log surface, hard shadows |
| `--line` | `#566C86` | inactive outlines, input underline, empty hearts |
| `--text` | `#F4F4F4` | body text, pixel borders, title bars |
| `--text-dim` | `#94B0C2` | labels, secondary log lines |
| `--accent` | `#FFCD75` | current stage, phase, primary action, approval card |
| `--ok` | `#A7F070` | done / pass / up |
| `--danger` | `#B13E53` | fill for failed, denied, stop (white text on it) |
| `--danger-text` | `#FF7B8A` | danger text on dark, full hearts |

Agent colours (sprites and lane headers only): Orchestrator `#FFCD75`, Specifier `#73EFF7`, Test Case Writer `#A7F070`, Coder `#EF7D57`, Tester `#C99CF5`.

All text/background pairs must reach 4.5:1 contrast. Dark text (`--bg`) is used on `--accent`, `--ok` and `--text` fills.

## 3. Typography

| Role | Font | Size | Notes |
|---|---|---|---|
| Display (logo, phase) | Press Start 2P | 20–24 px | 4 px hard text shadow in `--void` |
| Titles, tabs, buttons, stage map | Press Start 2P | 10–12 px | UPPERCASE, short labels only (≤ 14 chars) |
| Body, chat, logs, labels | VT323 | 20 px / 1.25 | sentence case for chat and docs |
| Code and skill editor | Monaco default monospace | 13 px | not themed with pixel fonts |

Fonts are self-hosted (the app is local and must work offline). Rendered docs (SPEC.md, reports) use VT323 for headings but a regular monospace at 14 px for long body text.

## 4. Pixel rules

- **Unit:** 4 px. Borders, shadow offsets, gaps between pixel shapes and sprite cells are multiples of it.
- **Spacing scale (px):** 4, 8, 12, 16, 24, 28.
- **Stepped border:** four box-shadows of one unit (`0 -4px`, `0 4px`, `-4px 0`, `4px 0`) in `--text`, leaving the corners open, on an element with 4 px margin.
- **Hard shadow:** panels add `8px 8px 0 4px var(--void)`; buttons use a `4px 4px 0` offset.
- **Sprites:** inline SVG on an integer grid, `shape-rendering="crispEdges"`, flat fills, max 3 colours. Only scale to integer cell sizes (12×12 grid → 48, 84, 96 px).
- **Controls:** min height 44 px. Focus ring: 4 px `--accent` outline, 4 px offset.

## 5. Agent sprites

![Agent sprites](docs/design/agents.svg)

One robot head per agent on a 12×12 grid, told apart by colour **and** silhouette so they stay distinguishable without colour.

| Agent | Colour | Silhouette | Face |
|---|---|---|---|
| Orchestrator | `#FFCD75` | three-point crown | square eyes, wide mouth |
| Specifier | `#73EFF7` | single antenna | narrow eyes |
| Test Case Writer | `#A7F070` | twin antennas | small mouth |
| Coder | `#EF7D57` | flat cap + visor with cyan glint | visor |
| Tester | `#C99CF5` | side ears + short antenna | widest mouth |

Source of truth for the shapes: `docs/design/agents.svg`. Ship them as one React `<AgentSprite agent size />` component.

Usage: app-bar logo (Orchestrator, 48 px), chat avatar (48 px), agent party (84 px), run cards and lane headers (24 px).

## 6. Graphic elements

![Elements](docs/design/elements.svg)

| Element | Spec |
|---|---|
| **Stage map** | Row of blocks under the app bar: `IDEA · SPEC · TESTS · BUILD · VERIFY · DONE`, joined by 24×8 px bars. Done = `--ok` fill. Current = `--accent` fill, stepped white border, `>` prefix, one size larger. Ahead = `--line` outline, dim text. Maps from `phase` (§7). `fixing` shows on the BUILD block with the label `FIX n`. |
| **Agent party** | Strip of the five sprites above the centre tabs, each with name and status word. Running agents get a dark cell with a 4 px `--accent` frame; parallel runs show a count (`CODER x2`). Clicking a sprite filters Activity to that agent. A running agent now and then says what it is doing in a **speech bubble** above its head: `--text` block, `--bg` VT323 text, 4 px tail, one or two words (≤ 13 chars, e.g. `READING`, `RUN TESTS`). Most lines come from its latest step, the rest are role chatter. The bubble is decorative (`aria-hidden`); the status word and the Activity lane carry the state. |
| **Fix-round hearts** | One heart per allowed fix round; full (`--danger-text`) = left, empty (`--line`) = used. Always with the text `FIX ROUNDS LEFT · 3 OF 5`. Above 10 rounds show the number only. |
| **Pixel panel** | Stepped border + hard shadow; title bar in `--text` with `--bg` Press Start 2P label. |
| **Buttons** | Primary: `--accent` (or `--bg` on an accent card) with hard shadow. Secondary: `--text` fill, dark label. Danger: `--danger` fill with stepped white border. |

## 7. Status language

| State | Word | Colour | Where |
|---|---|---|---|
| queued | `QUEUED` | `--text-dim` | party, run card |
| running | `RUNNING` | `--accent` | party, run card, lane header |
| done | `DONE` | `--ok` | party, run card |
| blocked | `BLOCKED` | `--accent` | run card, with question list |
| failed / stopped | `FAILED` / `STOPPED` | `--danger-text` | run card |
| denied write | `DENIED` | white on `--danger` row | activity lane |
| Orchestrator idle at a gate | `WAITING` | `--accent` | party |

Phase → stage map: `idea`→IDEA, `specifying`→SPEC, `test_planning`→TESTS, `building`/`fixing`→BUILD, `verifying`→VERIFY, `done`→DONE. `awaiting_user` keeps the current block and blinks its frame; `stopped` turns the current block `--danger`.

Tests use `PASS` / `FAIL` / `SKIP` with counts.

## 8. Layout

- **App bar** (`--panel-2`, 8 px `--void` bottom edge): Orchestrator sprite, `AC2` logo, nav (Projects, Skills, Agents, Settings; active = accent block), project name, Docker status.
- **Stage map** row below the app bar on the project workspace.
- **Project workspace:** 3 columns, `chat 1fr · centre 2fr · status 1fr`, 28 px gaps. Below 900 px they stack in that order.
  - **Chat** — user messages right-aligned on `--text`; Orchestrator messages on `--bg` with avatar; run cards one line; approval card is the only `--accent`-filled block, with **Approve** / **Changes** buttons.
  - **Centre** — agent party, then a `--void` panel with tabs (Activity, Docs, Files, Tests, Preview). Activity lanes: coloured header (agent colour), timestamped lines, tool output indented and dim, block cursor on the live line.
  - **Status** — phase (display size), hearts, gate checkboxes `[X]` / `[ ]`, container, **Stop all**.
- **Other pages** reuse the same parts: Projects = grid of pixel panels (name, mini stage map, hearts, running sprite); Skills and Agents = list panel + Monaco in a `--void` panel; Settings = stacked pixel panels with standard form controls.

## 9. Motion

- Running sprites act out an 8 s loop in whole-pixel steps (`steps(1)`): they bob (500 ms), stand still and look left and right, hop once, and blink now and then. Each agent starts at a different point of the loop, so neighbours do not move in step. Sprites that are not running stay still.
- Block cursor blinks on the live log line (1 s, `steps(1)`).
- Stage change: the new block's frame flashes twice. No transition longer than 120 ms, no easing.
- Speech bubbles pop in and out without a transition: shown about 3 s, then quiet for 2.5–7 s.
- All motion is disabled under `prefers-reduced-motion`, speech bubbles included.

## 10. Accessibility

- Real `<button>`, `<a>`, `<input>` + `<label>`; every action reachable by keyboard.
- Sprites, stage map and hearts have text alternatives (`role="img"` + `aria-label`); decorative copies are `aria-hidden`.
- State is never conveyed by colour or image alone (§7).
- Press Start 2P never below 10 px and never for running text.

## 11. Assets

```
docs/design/palette.svg     colour reference
docs/design/agents.svg      the five agent sprites (source of truth)
docs/design/elements.svg    stage map, hearts, buttons, pixel panel
```
