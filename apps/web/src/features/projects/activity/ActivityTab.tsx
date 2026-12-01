import { useEffect, useMemo, useRef } from "react";
import type { Run, SubAgentId } from "@ac2/shared";
import { AgentSprite, AGENT_LABEL } from "../../../components/pixel/AgentSprite";
import { StatusWord } from "../../../components/ui";
import { useRunEvents } from "../api";
import { runStatusWord } from "../status";
import { toActivityLines, type ActivityLine } from "./lines";

const MAX_LANES = 6;

/** Activity (SPEC §9.1, DESIGN §8): one lane per run, newest first; running and queued on top. */
export function ActivityTab({ runs, agentFilter }: { runs: Run[]; agentFilter: SubAgentId | null }) {
  const lanes = runs.filter((r) => !agentFilter || r.agent === agentFilter).slice(0, MAX_LANES);
  if (lanes.length === 0) {
    return <p className="text-text-dim">{agentFilter ? `No ${AGENT_LABEL[agentFilter]} runs yet.` : "No runs yet. The Orchestrator starts them."}</p>;
  }
  return (
    <div className="flex flex-col gap-4">
      {lanes.map((run) => (
        <Lane key={run.id} run={run} />
      ))}
    </div>
  );
}

function Lane({ run }: { run: Run }) {
  const live = run.status === "running";
  const events = useRunEvents(run.id, run.status !== "queued");
  const lines = useMemo(() => toActivityLines(events.data ?? [], { live }), [events.data, live]);
  const { word, tone } = runStatusWord(run.status);
  const body = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (live && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [lines.length, live]);

  return (
    <section aria-label={`${AGENT_LABEL[run.agent]} ${run.kind}: ${word}`} className="bg-void">
      <header className="flex flex-wrap items-center gap-3 px-3 py-2 text-bg" style={{ background: `var(--agent-${run.agent})` }}>
        <AgentSprite agent={run.agent} size={24} decorative animate={live} />
        <span className="px-label">{AGENT_LABEL[run.agent]}</span>
        <span>{run.kind}</span>
        <span className="ml-auto bg-bg px-2 py-1">
          <StatusWord word={word} tone={tone} />
        </span>
      </header>
      <p className="px-3 pt-2 text-text-dim">{run.task.split("\n")[0]}</p>
      {run.status === "queued" ? (
        <p className="px-3 pb-3 text-text-dim">Waiting for a free slot.</p>
      ) : (
        <ol ref={body} className="max-h-80 overflow-y-auto px-3 pb-3" aria-live={live ? "polite" : "off"}>
          {lines.map((l, i) => (
            <LineItem key={l.key} line={l} cursor={live && i === lines.length - 1} />
          ))}
          {events.isPending && <li className="text-text-dim">Loading…</li>}
        </ol>
      )}
    </section>
  );
}

const KIND_CLASS: Record<ActivityLine["kind"], string> = {
  text: "text-text",
  tool: "text-accent",
  output: "pl-6 text-text-dim",
  denied: "bg-danger px-2 text-text",
  commit: "text-ok",
  info: "text-text-dim",
  error: "text-danger-text",
  running: "text-accent",
};

function LineItem({ line, cursor }: { line: ActivityLine; cursor: boolean }) {
  const time = new Date(line.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const text = (
    <>
      <span className="mr-2 text-line">{time}</span>
      <span className={cursor ? "cursor-block" : undefined}>{line.text}</span>
    </>
  );
  return (
    <li className={`my-1 ${KIND_CLASS[line.kind]}`}>
      {line.detail ? (
        <details>
          <summary className="cursor-pointer">{text}</summary>
          <pre className="mt-1 max-h-60 overflow-auto bg-bg p-2 font-mono text-[13px] whitespace-pre-wrap text-text-dim">{line.detail}</pre>
        </details>
      ) : (
        text
      )}
    </li>
  );
}
