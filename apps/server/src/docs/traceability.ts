import type { TestCaseStatus, TestResult, Traceability } from "@ac2/shared";

/**
 * Traceability REQ → AC → TC → result (SPEC §9.1 Docs tab), parsed from the formats the role
 * skills prescribe:
 *   docs/SPEC.md        "### REQ-001 Title" (removed: "~~REQ-007~~"), "- AC-001.1 text"
 *   docs/TEST_PLAN.md   coverage matrix rows "| AC-001.1 | TC-001, TC-002 |" and
 *                       "Covers: AC-001.1, AC-001.2" lines under "### TC-001 …"
 *   test-run-<n>.json   Report.results: exact per-TC status from `tests` when present;
 *                       older reports without it: a TC fails when a bug names it in `testId`.
 * Parsing is lenient: unknown lines are ignored, so a half-written doc still renders.
 */

interface ParsedReq {
  id: string;
  title: string;
  removed: boolean;
  criteria: { id: string; text: string }[];
}

const REQ_HEADING = /^#{2,4}\s+(~~)?(REQ-\d+)(~~)?\s*(.*)$/;
const AC_LINE = /^\s*[-*]\s+(~~)?(AC-\d+\.\d+)(~~)?\s*(.*)$/;
const TC_ID = /TC-\d+/g;
const AC_ID = /AC-\d+\.\d+/g;

export function parseSpec(markdown: string): ParsedReq[] {
  const reqs: ParsedReq[] = [];
  let current: ParsedReq | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const h = REQ_HEADING.exec(line);
    if (h) {
      current = { id: h[2]!, title: h[4]!.replace(/^[-—:\s]+/, "").trim(), removed: Boolean(h[1] && h[3]), criteria: [] };
      reqs.push(current);
      continue;
    }
    if (/^#{1,2}\s/.test(line)) current = null; // a new top-level section ends the requirement
    const ac = AC_LINE.exec(line);
    if (ac && current) current.criteria.push({ id: ac[2]!, text: ac[4]!.trim() });
  }
  return reqs;
}

/** AC id → TC ids, from the coverage matrix and from "Covers:" lines. */
export function parseTestPlan(markdown: string): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  const add = (ac: string, tc: string) => {
    let set = map.get(ac);
    if (!set) map.set(ac, (set = new Set()));
    set.add(tc);
  };
  let currentTc: string | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const tcHeading = /^#{2,4}\s+(TC-\d+)/.exec(line);
    if (tcHeading) currentTc = tcHeading[1]!;
    else if (/^#{1,4}\s/.test(line)) currentTc = null;

    if (line.trim().startsWith("|")) {
      const cells = line.split("|").map((c) => c.trim());
      const acs = (cells[1] ?? "").match(AC_ID) ?? [];
      const tcs = cells.slice(2).join(" ").match(TC_ID) ?? [];
      for (const ac of acs) for (const tc of tcs) add(ac, tc);
    }
    const covers = /^\s*Covers:\s*(.*)$/i.exec(line);
    if (covers && currentTc) for (const ac of covers[1]!.match(AC_ID) ?? []) add(ac, currentTc);
  }
  return map;
}

export interface LatestResults {
  path: string;
  failed: number;
  bugs: { testId?: string }[];
  tests?: TestResult[];
}

/** A TC may map to several test functions (unit + e2e): failed beats passed beats skipped. */
function statusFromTests(tests: TestResult[]): Map<string, TestCaseStatus> {
  const rank: Record<TestResult["status"], number> = { failed: 3, passed: 2, skipped: 1 };
  const out = new Map<string, TestCaseStatus>();
  for (const t of tests) {
    const prev = out.get(t.id) as TestResult["status"] | undefined;
    if (!prev || rank[t.status] > rank[prev]) out.set(t.id, t.status);
  }
  return out;
}

export function buildTraceability(spec: string | null, testPlan: string | null, latest: LatestResults | null): Traceability {
  const coverage = testPlan ? parseTestPlan(testPlan) : new Map<string, Set<string>>();
  const perTest = latest?.tests ? statusFromTests(latest.tests) : null;
  const failing = new Set((latest?.bugs ?? []).map((b) => b.testId).filter((x): x is string => Boolean(x)));
  const statusOf = (tc: string): TestCaseStatus => {
    if (!latest) return "not_run";
    if (perTest) return perTest.get(tc) ?? "not_run"; // exact: a TC missing from the run did not run
    return failing.has(tc) ? "failed" : "passed";
  };

  return {
    requirements: (spec ? parseSpec(spec) : []).map((r) => ({
      ...r,
      criteria: r.criteria.map((c) => ({
        ...c,
        tests: [...(coverage.get(c.id) ?? [])].sort().map((id) => ({ id, status: statusOf(id) })),
      })),
    })),
    report: latest?.path ?? null,
    basis: !latest ? null : perTest ? "tests" : "bugs",
    docs: { spec: spec !== null, testPlan: testPlan !== null },
  };
}

/** Picks docs/reports/test-run-<n>.json with the highest n. */
export function latestReportPath(paths: string[]): string | null {
  let best: { n: number; path: string } | null = null;
  for (const p of paths) {
    const m = /^docs\/reports\/test-run-(\d+)\.json$/.exec(p);
    if (m && (!best || Number(m[1]) > best.n)) best = { n: Number(m[1]), path: p };
  }
  return best?.path ?? null;
}
