import type { RunnerEventType } from "@ac2/shared";

export type Emit = (type: RunnerEventType, payload: unknown) => void;

/** NDJSON on stdout: one `{type, runId, ts, payload}` object per line (SPEC §4.3 step 5). */
export function ndjsonEmitter(runId: string, write: (line: string) => void = (l) => process.stdout.write(l)): Emit {
  return (type, payload) => {
    write(JSON.stringify({ type, runId, ts: new Date().toISOString(), payload }) + "\n");
  };
}
