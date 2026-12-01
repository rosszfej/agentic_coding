import { lazy, Suspense, useState } from "react";
import { Button, Status } from "../../../components/ui";
import { useCommit, useDiff, useFile, useFiles, useGitLog } from "../api";

// Monaco is large: loaded only when a file or diff is opened.
const CodeViewer = lazy(() => import("../../../lib/monaco").then((m) => ({ default: m.CodeViewer })));
const CodeDiff = lazy(() => import("../../../lib/monaco").then((m) => ({ default: m.CodeDiff })));

/** Files (SPEC §9.1): tree + read-only viewer, git log, per-commit diff. */
export function FilesTab({ projectId }: { projectId: string }) {
  const [view, setView] = useState<"tree" | "history">("tree");
  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" aria-label="Files view" className="flex gap-2">
        {(["tree", "history"] as const).map((v) => (
          <Button key={v} role="tab" aria-selected={view === v} variant={view === v ? "primary" : "secondary"} onClick={() => setView(v)}>
            {v === "tree" ? "Files" : "Git log"}
          </Button>
        ))}
      </div>
      {view === "tree" ? <Tree projectId={projectId} /> : <History projectId={projectId} />}
    </div>
  );
}

function Tree({ projectId }: { projectId: string }) {
  const files = useFiles(projectId);
  const [open, setOpen] = useState<string | null>(null);
  const file = useFile(projectId, open);
  if (files.isPending) return <Status tone="neutral">Loading…</Status>;
  if (files.error) return <Status tone="error">{files.error.message}</Status>;

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(12rem,1fr)_3fr]">
      <ul className="max-h-[60vh] overflow-auto" aria-label="Project files">
        {files.data.entries.map((e) => {
          const depth = e.path.split("/").length - 1;
          const name = e.path.split("/").pop();
          return (
            <li key={e.path} style={{ paddingLeft: depth * 16 }}>
              {e.type === "dir" ? (
                <span className="text-text-dim">{name}/</span>
              ) : (
                <button type="button" onClick={() => setOpen(e.path)} className={`text-left hover:text-accent ${open === e.path ? "text-accent" : ""}`}>
                  {name}
                </button>
              )}
            </li>
          );
        })}
        {files.data.truncated && <li className="text-text-dim">… list truncated</li>}
      </ul>
      <div>
        {!open && <p className="text-text-dim">Select a file to view it.</p>}
        {open && file.isPending && <Status tone="neutral">Loading {open}…</Status>}
        {file.error && <Status tone="error">{file.error.message}</Status>}
        {file.data && (
          <>
            <p className="px-label mb-2 text-text-dim">
              {file.data.path}
              {file.data.truncated ? " (truncated)" : ""}
            </p>
            <Suspense fallback={<Status tone="neutral">Loading viewer…</Status>}>
              <CodeViewer path={file.data.path} value={file.data.content} />
            </Suspense>
          </>
        )}
      </div>
    </div>
  );
}

function History({ projectId }: { projectId: string }) {
  const log = useGitLog(projectId);
  const [sha, setSha] = useState<string | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const commit = useCommit(projectId, sha);
  const diff = useDiff(projectId, sha, path);
  if (log.isPending) return <Status tone="neutral">Loading history…</Status>;
  if (log.error) return <Status tone="error">{log.error.message}</Status>;

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(14rem,1fr)_3fr]">
      <ol className="max-h-[60vh] overflow-auto" aria-label="Commits">
        {log.data.map((c) => (
          <li key={c.sha}>
            <button
              type="button"
              onClick={() => {
                setSha(c.sha);
                setPath(null);
              }}
              className={`w-full py-1 text-left hover:text-accent ${sha === c.sha ? "text-accent" : ""}`}
            >
              <span className="text-line">{c.sha.slice(0, 7)}</span> {c.subject}
              <span className="block text-text-dim">
                {c.author} · {new Date(c.date).toLocaleString()}
              </span>
            </button>
          </li>
        ))}
      </ol>
      <div>
        {!sha && <p className="text-text-dim">Select a commit to see what changed.</p>}
        {commit.data && (
          <ul className="mb-3 flex flex-wrap gap-2" aria-label="Changed files">
            {commit.data.files.map((f) => (
              <li key={f.path}>
                <Button variant={path === f.path ? "primary" : "secondary"} onClick={() => setPath(f.path)}>
                  {f.status} {f.path}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {diff.error && <Status tone="error">{diff.error.message}</Status>}
        {diff.data && (
          <Suspense fallback={<Status tone="neutral">Loading diff…</Status>}>
            <CodeDiff path={diff.data.path} original={diff.data.original} modified={diff.data.modified} />
          </Suspense>
        )}
      </div>
    </div>
  );
}
