import type { Phase, RunStatus } from "@ac2/shared";

type Tone = "ok" | "error" | "neutral" | "accent";

/** Status language (DESIGN §7). */
export function runStatusWord(status: RunStatus): { word: string; tone: Tone } {
  switch (status) {
    case "queued":
      return { word: "QUEUED", tone: "neutral" };
    case "running":
      return { word: "RUNNING", tone: "accent" };
    case "done":
      return { word: "DONE", tone: "ok" };
    case "blocked":
      return { word: "BLOCKED", tone: "accent" };
    case "failed":
      return { word: "FAILED", tone: "error" };
    case "stopped":
      return { word: "STOPPED", tone: "error" };
  }
}

export const PHASE_LABEL: Record<Phase, string> = {
  idea: "IDEA",
  specifying: "SPEC",
  test_planning: "TESTS",
  building: "BUILD",
  verifying: "VERIFY",
  fixing: "FIXING",
  awaiting_user: "YOUR TURN",
  done: "DONE",
  stopped: "STOPPED",
};
