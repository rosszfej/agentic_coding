import { describe, expect, it } from "vitest";
import type { RunEvent } from "@ac2/shared";
import { activityLines, ALL_LINES, pickLine } from "../src/features/projects/chatter";

const sdk = (seq: number, type: "assistant" | "user", content: unknown[]): RunEvent => ({
  seq,
  type: "sdk",
  ts: "2026-12-01T10:00:00.000Z",
  payload: { type, message: { content } },
});
const tool = (name: string, input: unknown = {}) => ({ type: "tool_use", name, input });

describe("speech bubble lines", () => {
  it("describes the newest tool call, skipping tool results and bookkeeping events", () => {
    const events = [
      sdk(0, "assistant", [tool("Read", { file_path: "docs/SPEC.md" })]),
      sdk(1, "assistant", [{ type: "text", text: "Now the tests." }, tool("Bash", { command: "pnpm test" })]),
      sdk(2, "user", [{ type: "tool_result", content: "1 failed" }]),
      { seq: 3, type: "proxy.request", ts: "2026-12-01T10:00:01.000Z", payload: { allowed: true } },
    ];
    expect(activityLines(events)).toContain("TESTING");
    expect(activityLines(events.slice(0, 1))).toContain("READING");
  });

  it("tells bash commands apart and falls back for unknown ones", () => {
    expect(activityLines([sdk(0, "assistant", [tool("Bash", { command: "pnpm install" })])])).toEqual(["INSTALLING"]);
    expect(activityLines([sdk(0, "assistant", [tool("Bash", { command: "ls -la" })])])).toEqual(["RUNNING CMD"]);
  });

  it("says it is thinking after plain text and nothing for an unknown tool or no events", () => {
    expect(activityLines([sdk(0, "assistant", [{ type: "text", text: "Let me think." }])])).toContain("THINKING");
    expect(activityLines([sdk(0, "assistant", [tool("mcp__x__y")])])).toEqual([]);
    expect(activityLines([])).toEqual([]);
  });

  it("picks from the latest step or from the role, and always has a line", () => {
    const events = [sdk(0, "assistant", [tool("Edit")])];
    expect(pickLine("coder", events, () => 0)).toBe("EDITING");
    expect(pickLine("coder", events, () => 0.99)).toBe("ONE MORE FIX");
    expect(pickLine("orchestrator", [], () => 0)).toBe("PLANNING");
  });

  it("keeps every line short enough for the bubble", () => {
    for (const line of ALL_LINES) expect(line.length, line).toBeLessThanOrEqual(13);
  });
});
