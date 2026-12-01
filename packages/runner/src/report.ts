import { Report, REPORT_FENCE } from "@ac2/shared";

const FENCE_RE = new RegExp("```" + REPORT_FENCE + "[^\\n]*\\n([\\s\\S]*?)\\n?```", "g");

export type ExtractResult = { ok: true; report: Report } | { ok: false; error: string };

/** Takes the LAST ```ac2-report block in the text and validates it (SPEC §4.3 step 6). */
export function extractReport(text: string): ExtractResult {
  const blocks = [...text.matchAll(FENCE_RE)].map((m) => m[1] ?? "");
  const last = blocks.at(-1);
  if (last === undefined) return { ok: false, error: `no \`\`\`${REPORT_FENCE} block found in the final message` };

  let json: unknown;
  try {
    json = JSON.parse(last);
  } catch (err) {
    return { ok: false, error: `report block is not valid JSON: ${(err as Error).message}` };
  }
  const parsed = Report.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    return { ok: false, error: `report does not match the schema: ${issues}` };
  }
  return { ok: true, report: parsed.data };
}

export function failedReport(summary: string): Report {
  return { status: "failed", summary, artifacts: [] };
}
