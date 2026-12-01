import { useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { TestCaseStatus } from "@ac2/shared";
import { Button, Status, StatusWord } from "../../../components/ui";
import { useFile, useFiles, useTraceability } from "../api";

type View = { kind: "trace" } | { kind: "doc"; path: string };

/** Docs (SPEC §9.1): rendered SPEC.md, TEST_PLAN.md, reports, and REQ → AC → TC → result. */
export function DocsTab({ projectId }: { projectId: string }) {
  const files = useFiles(projectId);
  const [view, setView] = useState<View>({ kind: "trace" });
  const paths = new Set(files.data?.entries.map((e) => e.path) ?? []);
  const reports = [...paths]
    .filter((p) => /^docs\/reports\/test-run-\d+\.md$/.test(p))
    .sort((a, b) => runNo(b) - runNo(a));
  const docs = [
    { path: "docs/SPEC.md", label: "Spec" },
    { path: "docs/TEST_PLAN.md", label: "Test plan" },
    ...reports.map((p) => ({ path: p, label: `Run ${runNo(p)}` })),
  ];

  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" aria-label="Documents" className="flex flex-wrap gap-2">
        <Button role="tab" aria-selected={view.kind === "trace"} variant={view.kind === "trace" ? "primary" : "secondary"} onClick={() => setView({ kind: "trace" })}>
          Traceability
        </Button>
        {docs.map((d) => {
          const active = view.kind === "doc" && view.path === d.path;
          return (
            <Button
              key={d.path}
              role="tab"
              aria-selected={active}
              variant={active ? "primary" : "secondary"}
              disabled={!paths.has(d.path)}
              onClick={() => setView({ kind: "doc", path: d.path })}
            >
              {d.label}
            </Button>
          );
        })}
      </div>
      {view.kind === "trace" ? <TraceabilityTable projectId={projectId} /> : <Doc projectId={projectId} path={view.path} />}
    </div>
  );
}

function Doc({ projectId, path }: { projectId: string; path: string }) {
  const file = useFile(projectId, path);
  if (file.isPending) return <Status tone="neutral">Loading {path}…</Status>;
  if (file.error) return <Status tone="error">{file.error.message}</Status>;
  return (
    <article className="doc max-h-[65vh] overflow-auto">
      <Markdown remarkPlugins={[remarkGfm]}>{file.data.content}</Markdown>
    </article>
  );
}

const TC_WORD: Record<TestCaseStatus, { word: string; tone: "ok" | "error" | "neutral" }> = {
  passed: { word: "PASS", tone: "ok" },
  failed: { word: "FAIL", tone: "error" },
  skipped: { word: "SKIP", tone: "neutral" },
  not_run: { word: "NOT RUN", tone: "neutral" },
};

function TraceabilityTable({ projectId }: { projectId: string }) {
  const t = useTraceability(projectId);
  if (t.isPending) return <Status tone="neutral">Loading…</Status>;
  if (t.error) return <Status tone="error">{t.error.message}</Status>;
  if (!t.data.docs.spec) return <p className="text-text-dim">No docs/SPEC.md yet. The Specifier writes it.</p>;

  return (
    <div className="max-h-[65vh] overflow-auto">
      <p className="mb-2 text-text-dim">
        {!t.data.report
          ? "No test run yet."
          : t.data.basis === "tests"
            ? `Results from ${t.data.report}.`
            : `Results from ${t.data.report} (estimated: this report has no per-test list, so a test case counts as failed when a bug names it).`}
        {!t.data.docs.testPlan && " No docs/TEST_PLAN.md yet."}
      </p>
      <table className="w-full border-collapse">
        <thead>
          <tr className="px-label text-left text-text-dim">
            <th className="p-2">Req</th>
            <th className="p-2">Acceptance criterion</th>
            <th className="p-2">Tests</th>
          </tr>
        </thead>
        <tbody>
          {t.data.requirements.map((r) =>
            (r.criteria.length ? r.criteria : [null]).map((c, i) => (
              <tr key={`${r.id}-${c?.id ?? "none"}`} className={`border-t-4 border-bg align-top ${r.removed ? "text-line line-through" : ""}`}>
                {i === 0 && (
                  <td className="p-2" rowSpan={Math.max(1, r.criteria.length)}>
                    <span className="text-accent">{r.id}</span> {r.title}
                  </td>
                )}
                <td className="p-2">{c ? <><span className="text-text-dim">{c.id}</span> {c.text}</> : <span className="text-text-dim">no criteria</span>}</td>
                <td className="p-2">
                  {c && c.tests.length === 0 && !r.removed && <StatusWord word="NO TEST" tone="accent" />}
                  <ul className="flex flex-col gap-1">
                    {c?.tests.map((tc) => (
                      <li key={tc.id}>
                        {tc.id} <StatusWord {...TC_WORD[tc.status]} />
                      </li>
                    ))}
                  </ul>
                </td>
              </tr>
            )),
          )}
        </tbody>
      </table>
    </div>
  );
}

function runNo(path: string): number {
  return Number(/test-run-(\d+)/.exec(path)?.[1] ?? 0);
}
