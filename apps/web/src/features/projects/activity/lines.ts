import type { RunEvent } from "@ac2/shared";

export type LineKind = "text" | "tool" | "output" | "denied" | "commit" | "info" | "error";

export interface ActivityLine {
  key: string;
  ts: string;
  kind: LineKind;
  text: string;
  /** Full tool input / output, shown when the line is expanded. */
  detail?: string;
}

type Block = { type: string; text?: string; name?: string; input?: unknown; content?: unknown; is_error?: boolean };
type SdkMessage = { type?: string; message?: { content?: Block[] | string } };

const MAX_LINE = 160;

/**
 * Turns a run's NDJSON events into timeline lines (SPEC §9.1 Activity, DESIGN §7):
 * assistant text, tool calls (expandable input), tool output (dim, expandable), and every
 * policy/proxy denial as a DENIED line. Bookkeeping events are dropped.
 */
export function toActivityLines(events: RunEvent[]): ActivityLine[] {
  const lines: ActivityLine[] = [];
  for (const e of events) {
    const add = (kind: LineKind, text: string, detail?: string, i = 0) =>
      lines.push({ key: `${e.seq}-${i}`, ts: e.ts, kind, text: oneLine(text), ...(detail !== undefined ? { detail } : {}) });
    const p = (e.payload ?? {}) as Record<string, unknown>;

    switch (e.type) {
      case "runner.started":
        add("info", `Started (${String(p.model ?? "")})`);
        break;
      case "sdk": {
        const msg = p as SdkMessage;
        const content = msg.message?.content;
        if (!Array.isArray(content)) break;
        content.forEach((b, i) => {
          if (msg.type === "assistant" && b.type === "text" && b.text?.trim()) add("text", b.text, b.text.length > MAX_LINE ? b.text : undefined, i);
          if (msg.type === "assistant" && b.type === "tool_use") add("tool", `${b.name} ${summarizeInput(b.name, b.input)}`, pretty(b.input), i);
          if (msg.type === "user" && b.type === "tool_result") {
            const out = resultText(b.content);
            add(b.is_error ? "error" : "output", out || "(no output)", out, i);
          }
        });
        break;
      }
      case "policy.denied":
        add("denied", `DENIED ${String(p.tool ?? "")} ${String(p.path ?? p.command ?? "")} — ${String(p.reason ?? "")}`);
        break;
      case "policy.reverted":
        add("denied", `REVERTED ${(p.paths as string[] | undefined)?.join(", ") ?? ""} — ${String(p.reason ?? "")}`);
        break;
      case "proxy.request":
        if (!p.allowed) add("denied", `DENIED network ${String(p.target ?? "")} — ${String(p.reason ?? "")}`);
        else if (p.route === "connect") add("info", `Network ${String(p.target ?? "")}`);
        break;
      case "report.retry":
        add("info", `Asked again for a valid report (${String(p.error ?? "")})`);
        break;
      case "commit":
        add("commit", `Commit ${String(p.sha ?? "").slice(0, 8)} ${String(p.message ?? "")}`);
        break;
      case "runner.error":
        add("error", String(p.message ?? "runner error"));
        break;
      case "result": {
        const r = (p.report ?? {}) as { status?: string; summary?: string };
        add(r.status === "failed" ? "error" : "info", `Report: ${String(r.status ?? "?").toUpperCase()} — ${r.summary ?? ""}`);
        break;
      }
    }
  }
  return lines;
}

function summarizeInput(name: string | undefined, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const v = i.command ?? i.file_path ?? i.notebook_path ?? i.pattern ?? i.path ?? i.query ?? "";
  return name === "Bash" ? `$ ${String(v)}` : String(v).replace(/^\/workspace\//, "");
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c: { text?: string }) => c.text ?? "").join("\n");
  return "";
}

function oneLine(text: string): string {
  const first = text.trim().split("\n")[0] ?? "";
  return first.length > MAX_LINE ? `${first.slice(0, MAX_LINE)}…` : first;
}

function pretty(v: unknown): string {
  return typeof v === "string" ? v : JSON.stringify(v, null, 2);
}
