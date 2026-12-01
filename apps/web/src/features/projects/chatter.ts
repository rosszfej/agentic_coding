import type { AgentId, RunEvent } from "@ac2/shared";

/**
 * What a running sprite says in its speech bubble (DESIGN §6): one or two words, at most
 * 13 characters. Most lines come from the agent's latest step, the rest from its role.
 */
const ROLE_LINES: Record<AgentId, string[]> = {
  orchestrator: ["PLANNING", "WHO'S NEXT?", "DELEGATING", "CHECKING", "ON IT"],
  specifier: ["SPECCING", "WRITING ACS", "WHAT IF...", "SCOPE!", "REQ-001..."],
  test_writer: ["GIVEN WHEN", "TC-001...", "RED = GOOD", "EDGE CASE?", "ASSERT!"],
  coder: ["CODING", "ALMOST...", "REFACTOR", "MAKE IT GREEN", "ONE MORE FIX"],
  tester: ["BUG HUNT", "CLICK CLICK", "POKING", "LOOKS OK?", "AHA!"],
};

const TOOL_LINES: Record<string, string[]> = {
  Read: ["READING", "LET ME SEE"],
  Glob: ["SEARCHING", "WHERE IS IT"],
  Grep: ["SEARCHING", "WHERE IS IT"],
  Write: ["WRITING", "NEW FILE"],
  Edit: ["EDITING", "TWEAKING"],
  MultiEdit: ["EDITING", "TWEAKING"],
  TodoWrite: ["PLANNING", "TO-DO LIST"],
  WebFetch: ["BROWSING"],
  WebSearch: ["BROWSING"],
  Skill: ["LEARNING"],
};

const BASH_LINES: [RegExp, string[]][] = [
  [/\b(vitest|playwright|test(:\w+)?)\b/, ["TESTING", "RUN TESTS"]],
  [/\b(install|add)\b/, ["INSTALLING"]],
  [/\bgit\b/, ["GIT STUFF"]],
  [/\b(build|tsc|typecheck|lint)\b/, ["BUILDING", "COMPILING"]],
];

const THINKING_LINES = ["THINKING", "HMM..."];
const OTHER_COMMAND_LINES = ["RUNNING CMD"];

type Block = { type?: string; text?: string; name?: string; input?: unknown };

/** Lines for the newest thing the run did, or [] when its events say nothing usable. */
export function activityLines(events: RunEvent[]): string[] {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type !== "sdk") continue;
    const msg = (e.payload ?? {}) as { type?: string; message?: { content?: Block[] | string } };
    const content = msg.message?.content;
    if (msg.type !== "assistant" || !Array.isArray(content)) continue;
    const tool = content.filter((b) => b.type === "tool_use").at(-1);
    if (!tool) return content.some((b) => b.type === "text" && b.text?.trim()) ? THINKING_LINES : [];
    if (tool.name === "Bash") {
      const command = String((tool.input as { command?: unknown } | undefined)?.command ?? "");
      return BASH_LINES.find(([re]) => re.test(command))?.[1] ?? OTHER_COMMAND_LINES;
    }
    return TOOL_LINES[tool.name ?? ""] ?? [];
  }
  return [];
}

/** Share of bubbles that describe the latest step when there is one. */
const ACTIVITY_SHARE = 0.7;

export function pickLine(agent: AgentId, events: RunEvent[], random: () => number = Math.random): string {
  const activity = activityLines(events);
  const pool = activity.length > 0 && random() < ACTIVITY_SHARE ? activity : ROLE_LINES[agent];
  return pool[Math.floor(random() * pool.length)] ?? pool[0]!;
}

/** Every line a bubble can show (for the length check in the tests). */
export const ALL_LINES: string[] = [
  ...Object.values(ROLE_LINES),
  ...Object.values(TOOL_LINES),
  ...BASH_LINES.map(([, lines]) => lines),
  THINKING_LINES,
  OTHER_COMMAND_LINES,
].flat();
