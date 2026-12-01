import { REPORT_FENCE, type RunRequest } from "@ac2/shared";

/** The user-turn prompt for a run: task + the contract ac2 enforces around it. */
export function buildPrompt(req: RunRequest): string {
  const lines = [
    `# Task for the ${req.agent} (kind: ${req.kind})`,
    "",
    req.task.trim(),
    "",
  ];
  if (req.files?.length) {
    lines.push("## Declared write scope", ...req.files.map((f) => `- ${f}`), "");
  }
  lines.push(
    "## Rules enforced by ac2",
    `- You may write only: ${req.writePolicy.allow.join(", ") || "(nothing)"}.`,
    req.writePolicy.deny.length ? `- You must never write: ${req.writePolicy.deny.join(", ")}.` : "",
    "- Writes outside these paths are denied, and changes made any other way (e.g. via Bash) are reverted after the run.",
    "- /tmp is free scratch space; it is not kept.",
    "- Do not commit or push. ac2 commits your changes when the run ends.",
    "",
    "## Required final output",
    `End your final message with exactly one fenced \`\`\`${REPORT_FENCE} block containing a JSON object:`,
    "`{ status: \"done\"|\"blocked\"|\"failed\", summary: string (1–3 sentences, first line becomes the commit message), artifacts: string[], questions?: string[], next?: string, ...agent-specific fields from your role skill }`.",
  );
  return lines.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
}

export function buildReportRetryPrompt(error: string): string {
  return [
    `Your final message did not contain a valid \`\`\`${REPORT_FENCE} block (${error}).`,
    `Do not do any further work. Reply with only the \`\`\`${REPORT_FENCE} block describing the work you already did.`,
  ].join(" ");
}
