import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Approval, ChatMessage, Run } from "@ac2/shared";
import { AgentSprite, AGENT_LABEL } from "../../components/pixel/AgentSprite";
import { Button, Status, StatusWord, TextArea } from "../../components/ui";
import { useResolveApproval, useSendMessage } from "./api";
import { runStatusWord } from "./status";

type Item =
  | { kind: "message"; at: string; message: ChatMessage }
  | { kind: "run"; at: string; run: Run }
  | { kind: "approval"; at: string; approval: Approval };

/** Chat column (DESIGN §8): messages, one-line run cards and approval cards in time order. */
export function ChatPanel({
  projectId,
  messages,
  runs,
  approvals,
  streaming,
  busy,
}: {
  projectId: string;
  messages: ChatMessage[];
  runs: Run[];
  approvals: Approval[];
  streaming: string;
  busy: boolean;
}) {
  const items = useMemo<Item[]>(
    () =>
      [
        ...messages.map((m): Item => ({ kind: "message", at: m.createdAt, message: m })),
        ...runs.map((r): Item => ({ kind: "run", at: r.queuedAt ?? r.startedAt ?? "", run: r })),
        ...approvals.map((a): Item => ({ kind: "approval", at: a.createdAt, approval: a })),
      ].sort((a, b) => a.at.localeCompare(b.at)),
    [messages, runs, approvals],
  );

  // Scroll only the chat list (never the window) to the newest item.
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items.length, streaming]);

  return (
    <section className="px-panel flex h-[calc(100vh-220px)] min-h-[480px] flex-col" aria-label="Chat with the Orchestrator">
      <h2 className="px-title">Chat</h2>
      <ol ref={list} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4" aria-live="polite">
        {items.map((item) =>
          item.kind === "message" ? (
            <MessageBubble key={`m-${item.message.id}`} message={item.message} />
          ) : item.kind === "run" ? (
            <RunCard key={`r-${item.run.id}`} run={item.run} />
          ) : (
            <ApprovalCard key={`a-${item.approval.id}`} projectId={projectId} approval={item.approval} />
          ),
        )}
        {streaming && (
          <li className="flex items-start gap-3">
            <AgentSprite agent="orchestrator" size={48} decorative />
            <p className="cursor-block bg-bg p-3 whitespace-pre-wrap">{streaming}</p>
          </li>
        )}
        {busy && !streaming && (
          <li className="flex items-center gap-3 text-text-dim">
            <AgentSprite agent="orchestrator" size={24} decorative animate />
            <span className="cursor-block">Orchestrator is working</span>
          </li>
        )}
      </ol>
      <Composer projectId={projectId} />
    </section>
  );
}

function MessageBubble({ message }: { message: ChatMessage }) {
  if (message.role === "user") {
    return (
      <li className="ml-8 self-end bg-text p-3 whitespace-pre-wrap text-bg">
        <span className="sr-only">You: </span>
        {message.content}
      </li>
    );
  }
  if (message.role === "system") {
    return (
      <li className="border-l-4 border-line pl-3 whitespace-pre-wrap text-text-dim">
        <span className="sr-only">ac2: </span>
        {message.content}
      </li>
    );
  }
  return (
    <li className="mr-4 flex items-start gap-3">
      <AgentSprite agent="orchestrator" size={48} decorative />
      <p className="bg-bg p-3 whitespace-pre-wrap">
        <span className="sr-only">Orchestrator: </span>
        {message.content}
      </p>
    </li>
  );
}

function RunCard({ run }: { run: Run }) {
  const { word, tone } = runStatusWord(run.status);
  const duration = run.startedAt && run.finishedAt ? formatDuration(Date.parse(run.finishedAt) - Date.parse(run.startedAt)) : null;
  return (
    <li className="flex flex-wrap items-center gap-3 bg-void px-3 py-2" aria-label={`${AGENT_LABEL[run.agent]} ${run.kind} run: ${word}`}>
      <AgentSprite agent={run.agent} size={24} decorative animate={run.status === "running"} />
      <span className="px-label" style={{ color: `var(--agent-${run.agent})` }}>
        {AGENT_LABEL[run.agent]}
      </span>
      <span className="text-text-dim">{run.kind}</span>
      <span className="text-text-dim">{run.skillVersion ? `skill v${run.skillVersion}` : run.skillVersionId ? "project skill" : ""}</span>
      <StatusWord word={word} tone={tone} />
      {duration && <span className="text-text-dim">{duration}</span>}
      {run.report && run.status !== "running" && <span className="basis-full text-text-dim">{run.report.summary.split("\n")[0]}</span>}
      {run.status === "blocked" && run.report?.questions?.length ? (
        <ul className="basis-full list-inside list-disc text-accent">
          {run.report.questions.map((q) => (
            <li key={q}>{q}</li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

const GATE_TITLE: Record<Approval["gate"], string> = {
  spec: "Approve the spec",
  test_plan: "Approve the test plan",
  fix_round: "Start a fix round",
  final: "Final approval",
};

function ApprovalCard({ projectId, approval }: { projectId: string; approval: Approval }) {
  const resolve = useResolveApproval(projectId);
  const [feedback, setFeedback] = useState("");
  const [asking, setAsking] = useState(false);
  const pending = approval.status === "pending";

  if (!pending) {
    return (
      <li className="bg-void px-3 py-2 text-text-dim">
        <span className="px-label">{GATE_TITLE[approval.gate]}</span>{" "}
        <StatusWord word={approval.status === "approved" ? "APPROVED" : "CHANGES"} tone={approval.status === "approved" ? "ok" : "accent"} />
        {approval.feedback && <span className="block">“{approval.feedback}”</span>}
      </li>
    );
  }

  return (
    <li className="px-border bg-accent p-4 text-bg" role="group" aria-label={GATE_TITLE[approval.gate]}>
      <h3 className="px-label">{GATE_TITLE[approval.gate]}</h3>
      <p className="mt-2 whitespace-pre-wrap">{approval.summary}</p>
      {approval.files.length > 0 && <p className="mt-1">Files: {approval.files.join(", ")}</p>}
      {asking && (
        <label className="mt-3 block">
          <span className="px-label">What should change?</span>
          <textarea
            className="mt-2 min-h-20 w-full bg-bg p-2 text-text"
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            autoFocus
          />
        </label>
      )}
      <div className="mt-3 flex flex-wrap gap-3">
        <Button variant="on-accent" disabled={resolve.isPending} onClick={() => resolve.mutate({ approvalId: approval.id, approved: true })}>
          Approve
        </Button>
        {asking ? (
          <Button
            variant="secondary"
            disabled={resolve.isPending || !feedback.trim()}
            onClick={() => resolve.mutate({ approvalId: approval.id, approved: false, feedback: feedback.trim() })}
          >
            Send changes
          </Button>
        ) : (
          <Button variant="secondary" onClick={() => setAsking(true)}>
            Changes
          </Button>
        )}
      </div>
      {resolve.error && <p className="mt-2">{resolve.error.message}</p>}
    </li>
  );
}

function Composer({ projectId }: { projectId: string }) {
  const [text, setText] = useState("");
  const send = useSendMessage(projectId);
  const submit = () => {
    const t = text.trim();
    if (!t) return;
    send.mutate(t, { onSuccess: () => setText("") });
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };
  return (
    <form
      className="flex flex-col gap-2 border-t-4 border-void p-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label className="sr-only" htmlFor={`composer-${projectId}`}>
        Message to the Orchestrator
      </label>
      <TextArea
        id={`composer-${projectId}`}
        className="!max-w-none !min-h-16"
        placeholder="Message the Orchestrator (Enter to send, Shift+Enter for a new line)"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
      />
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={!text.trim() || send.isPending}>
          Send
        </Button>
        {send.error && <Status tone="error">{send.error.message}</Status>}
      </div>
    </form>
  );
}

function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}
