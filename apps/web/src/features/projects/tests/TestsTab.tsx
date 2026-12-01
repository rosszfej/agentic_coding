import type { Run } from "@ac2/shared";
import { StatusWord } from "../../../components/ui";

const SEVERITY_TONE = { blocker: "error", major: "error", minor: "accent" } as const;

/** Tests (SPEC §9.1): latest tester run, bug list, history per run. */
export function TestsTab({ runs }: { runs: Run[] }) {
  const testRuns = runs.filter((r) => r.agent === "tester" && r.report?.results).reverse(); // oldest → newest
  const latest = testRuns.at(-1);
  const results = latest?.report?.results;
  if (!results) return <p className="text-text-dim">No test run yet. The Tester runs all tests after each build.</p>;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap gap-6" aria-label="Latest test run">
        <Count label="PASS" value={results.passed} tone="ok" />
        <Count label="FAIL" value={results.failed} tone="error" />
        <Count label="SKIP" value={results.skipped} tone="neutral" />
        <span className="self-end text-text-dim">{latest.report?.summary.split("\n")[0]}</span>
      </div>

      <section aria-label="Bugs">
        <h3 className="px-label mb-2 text-text-dim">Bugs ({results.bugs.length})</h3>
        {results.bugs.length === 0 ? (
          <p className="text-ok">No open bugs.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {results.bugs.map((b) => (
              <li key={b.id} className="bg-bg p-2">
                <details>
                  <summary className="cursor-pointer">
                    <StatusWord word={b.severity.toUpperCase()} tone={SEVERITY_TONE[b.severity]} /> {b.id} {b.title}
                    {b.testId && <span className="text-text-dim"> · {b.testId}</span>}
                  </summary>
                  <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-4 text-text-dim">
                    <dt>Steps</dt>
                    <dd className="whitespace-pre-wrap">{b.steps}</dd>
                    <dt>Expected</dt>
                    <dd>{b.expected}</dd>
                    <dt>Actual</dt>
                    <dd>{b.actual}</dd>
                  </dl>
                </details>
              </li>
            ))}
          </ul>
        )}
      </section>

      {results.tests && <TestList tests={results.tests} />}

      <History runs={testRuns} />
    </div>
  );
}

const ORDER = { failed: 0, skipped: 1, passed: 2 } as const;
const WORD = { passed: ["PASS", "ok"], failed: ["FAIL", "error"], skipped: ["SKIP", "neutral"] } as const;

/** Every executed test of the latest run, failures first. */
function TestList({ tests }: { tests: NonNullable<NonNullable<NonNullable<Run["report"]>["results"]>["tests"]> }) {
  const sorted = [...tests].sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.id.localeCompare(b.id));
  const failed = sorted.filter((t) => t.status === "failed").length;
  return (
    <section aria-label="Test cases">
      <details open={failed > 0}>
        <summary className="px-label mb-2 cursor-pointer text-text-dim">
          Test cases ({tests.length}
          {failed ? `, ${failed} failing` : ""})
        </summary>
        <ul className="flex max-h-72 flex-col gap-1 overflow-auto">
          {sorted.map((t, i) => (
            <li key={`${t.id}-${t.level}-${i}`} className="flex flex-wrap gap-3 bg-bg px-2 py-1">
              <StatusWord word={WORD[t.status][0]} tone={WORD[t.status][1]} />
              <span className="text-text-dim">{t.level}</span>
              <span>{t.title}</span>
              {t.file && <span className="text-line">{t.file}</span>}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

function Count({ label, value, tone }: { label: string; value: number; tone: "ok" | "error" | "neutral" }) {
  return (
    <div className="flex flex-col">
      <StatusWord word={label} tone={tone} />
      <span className="font-pixel text-[20px]">{value}</span>
    </div>
  );
}

const SERIES = [
  { key: "passed", label: "PASS", color: "var(--ok)" },
  { key: "failed", label: "FAIL", color: "var(--danger-text)" },
  { key: "skipped", label: "SKIP", color: "var(--line)" },
] as const;

/**
 * Stacked bars per test run (dataviz skill): one axis, status colours from DESIGN.md with a
 * legend, a native tooltip per bar, and the same numbers as a table (never colour alone).
 * Hard pixels: no rounded ends, 4px gaps.
 */
function History({ runs }: { runs: Run[] }) {
  const data = runs.map((r, i) => ({ n: i + 1, ...r.report!.results! }));
  const max = Math.max(1, ...data.map((d) => d.passed + d.failed + d.skipped));
  const H = 120;
  const BAR = 24;
  const GAP = 12;
  const width = data.length * (BAR + GAP) + GAP;

  return (
    <section aria-label="Test history">
      <h3 className="px-label mb-2 text-text-dim">History</h3>
      <ul className="mb-2 flex gap-4" aria-label="Legend">
        {SERIES.map((s) => (
          <li key={s.key} className="flex items-center gap-2">
            <span aria-hidden className="inline-block h-3 w-3" style={{ background: s.color }} />
            <span className="px-label">{s.label}</span>
          </li>
        ))}
      </ul>
      <div className="overflow-x-auto">
        <svg width={width} height={H + 24} role="img" aria-label={`Test results of ${data.length} runs`} shapeRendering="crispEdges">
          <line x1={0} x2={width} y1={H} y2={H} stroke="var(--line)" strokeWidth={4} />
          {data.map((d, i) => {
            let y = H;
            const x = GAP + i * (BAR + GAP);
            return (
              <g key={d.n}>
                <title>{`Run ${d.n}: ${d.passed} passed, ${d.failed} failed, ${d.skipped} skipped`}</title>
                {SERIES.map((s) => {
                  const h = Math.round((d[s.key] / max) * (H - 8));
                  if (h === 0) return null;
                  y -= h;
                  const rect = <rect key={s.key} x={x} y={y + 2} width={BAR} height={Math.max(1, h - 2)} fill={s.color} />;
                  return rect;
                })}
                <rect x={x - GAP / 2} y={0} width={BAR + GAP} height={H} fill="transparent" />
                <text x={x + BAR / 2} y={H + 18} textAnchor="middle" fill="var(--text-dim)" fontFamily="VT323, monospace" fontSize={18}>
                  {d.n}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <details className="mt-2">
        <summary className="cursor-pointer text-text-dim">Show as table</summary>
        <table className="mt-2">
          <thead>
            <tr className="px-label text-left text-text-dim">
              <th className="pr-4">Run</th>
              <th className="pr-4">Pass</th>
              <th className="pr-4">Fail</th>
              <th className="pr-4">Skip</th>
              <th>Bugs</th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.n}>
                <td className="pr-4">{d.n}</td>
                <td className="pr-4">{d.passed}</td>
                <td className="pr-4">{d.failed}</td>
                <td className="pr-4">{d.skipped}</td>
                <td>{d.bugs.length}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}
