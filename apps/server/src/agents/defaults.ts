import type { AgentId, AgentSettings } from "@ac2/shared";

/** Default agent settings (SPEC §6.4) with write policies (SPEC §5.3). */
export const DEFAULT_AGENT_SETTINGS: Record<AgentId, AgentSettings> = {
  orchestrator: {
    agent: "orchestrator",
    model: "claude-opus-5-5",
    maxTurns: 40,
    timeoutS: null,
    allowedTools: [], // ac2 MCP tools only; built-ins are disabled in code, not by this list
    librarySkills: [],
    writePolicy: null,
  },
  specifier: {
    agent: "specifier",
    model: "claude-opus-5-5",
    maxTurns: 60,
    timeoutS: 20 * 60,
    // No WebFetch for any agent (SPEC 0.2 §6.4): it needs open egress; WebSearch runs on Anthropic's side.
    allowedTools: ["Read", "Write", "Edit", "Glob", "Grep", "WebSearch"],
    librarySkills: ["node-ts-stack"],
    writePolicy: { allow: ["docs/SPEC.md", "docs/spec/**"], deny: [] },
  },
  test_writer: {
    agent: "test_writer",
    model: "claude-sonnet-5-5",
    maxTurns: 80,
    timeoutS: 30 * 60,
    allowedTools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash"],
    librarySkills: ["node-ts-stack"],
    writePolicy: {
      allow: ["docs/TEST_PLAN.md", "tests/**", "playwright.config.ts", "vitest.config.ts"],
      deny: ["src/**", "docs/SPEC.md"],
    },
  },
  coder: {
    agent: "coder",
    model: "claude-sonnet-5-5",
    maxTurns: 150,
    timeoutS: 45 * 60,
    allowedTools: ["Read", "Write", "Edit", "MultiEdit", "Glob", "Grep", "Bash"],
    librarySkills: ["node-ts-stack"],
    writePolicy: {
      allow: ["**"],
      deny: ["tests/**", "docs/SPEC.md", "docs/TEST_PLAN.md", "docs/reports/**"],
    },
  },
  tester: {
    agent: "tester",
    model: "claude-sonnet-5-5",
    maxTurns: 80,
    timeoutS: 30 * 60,
    allowedTools: ["Read", "Write", "Glob", "Grep", "Bash"],
    librarySkills: ["node-ts-stack"],
    writePolicy: { allow: ["docs/reports/**"], deny: [] },
  },
};
