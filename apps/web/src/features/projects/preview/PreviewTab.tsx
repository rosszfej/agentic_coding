import { useState } from "react";
import { Button, Status, StatusWord } from "../../../components/ui";
import { usePreview, usePreviewAction } from "../api";

/** Preview (SPEC §9.1): start/stop `pnpm dev` in the container, show it in an iframe. */
export function PreviewTab({ projectId }: { projectId: string }) {
  const preview = usePreview(projectId);
  const action = usePreviewAction(projectId);
  const [which, setWhich] = useState<"dev" | "start">("dev");
  const s = action.data ?? preview.data;
  const url = s?.urls[which] ?? null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={action.isPending || s?.running} onClick={() => action.mutate("start")}>
          Start
        </Button>
        <Button variant="danger" disabled={action.isPending || !s?.running} onClick={() => action.mutate("stop")}>
          Stop
        </Button>
        {s && <StatusWord word={s.running ? "RUNNING" : "STOPPED"} tone={s.running ? "accent" : "neutral"} />}
        <label className="flex items-center gap-2">
          <span className="px-label text-text-dim">Port</span>
          <select className="min-h-11 bg-void px-2" value={which} onChange={(e) => setWhich(e.target.value as "dev" | "start")}>
            <option value="dev">dev (5173)</option>
            <option value="start">start (3000)</option>
          </select>
        </label>
        {url && (
          <a href={url} target="_blank" rel="noreferrer" className="px-label text-accent underline">
            Open in new tab
          </a>
        )}
      </div>
      {preview.error && !action.data && <Status tone="error">{preview.error.message}</Status>}
      {action.error && <Status tone="error">{action.error.message}</Status>}
      {s?.running && url ? (
        <iframe title="App preview" src={url} className="h-[60vh] w-full border-4 border-text bg-white" />
      ) : (
        <p className="text-text-dim">Start the dev server to preview the app. It runs inside the project's container.</p>
      )}
      {s && s.logTail.length > 0 && (
        <details>
          <summary className="cursor-pointer text-text-dim">Dev server log</summary>
          <pre className="max-h-48 overflow-auto bg-bg p-2 font-mono text-[13px] text-text-dim">{s.logTail.join("\n")}</pre>
        </details>
      )}
    </div>
  );
}
