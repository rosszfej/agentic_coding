import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Env var the runner sets for the agent; every process the agent starts inherits it. */
export const RUN_MARKER = "AC2_RUN_ID";

export interface LeftoverProcess {
  pid: number;
  command: string;
}

/**
 * Finds processes started during this run that are still alive, e.g. a `vite preview` or test
 * server sent to the background and forgotten (they would hold ports 3000/4300 for the next
 * agent). Identified by the inherited AC2_RUN_ID, which survives daemonising and reparenting,
 * so parallel runs and the user's preview (started without it) are never touched.
 * Linux only (/proc); elsewhere it finds nothing.
 */
export function findRunProcesses(runId: string, opts: { procRoot?: string; selfPid?: number } = {}): LeftoverProcess[] {
  const procRoot = opts.procRoot ?? "/proc";
  const self = opts.selfPid ?? process.pid;
  const needle = `${RUN_MARKER}=${runId}`;
  let entries: string[];
  try {
    entries = readdirSync(procRoot).filter((e) => /^\d+$/.test(e));
  } catch {
    return [];
  }
  const found: LeftoverProcess[] = [];
  for (const e of entries) {
    const pid = Number(e);
    if (pid === self) continue;
    try {
      const env = readFileSync(join(procRoot, e, "environ"), "utf8").split("\0");
      if (!env.includes(needle)) continue;
      const command = readFileSync(join(procRoot, e, "cmdline"), "utf8").split("\0").filter(Boolean).join(" ");
      found.push({ pid, command: command.slice(0, 200) });
    } catch {
      // gone in the meantime, or not ours to read
    }
  }
  return found;
}

/** TERM, then KILL whatever is still alive after the grace period. Returns what was found. */
export async function stopRunProcesses(
  runId: string,
  opts: { procRoot?: string; selfPid?: number; graceMs?: number; kill?: (pid: number, signal: NodeJS.Signals) => void } = {},
): Promise<LeftoverProcess[]> {
  const kill = opts.kill ?? ((pid, signal) => process.kill(pid, signal));
  const leftovers = findRunProcesses(runId, opts);
  if (!leftovers.length) return [];
  for (const p of leftovers) tryKill(kill, p.pid, "SIGTERM");
  await new Promise((r) => setTimeout(r, opts.graceMs ?? 2000));
  for (const p of findRunProcesses(runId, opts)) tryKill(kill, p.pid, "SIGKILL");
  return leftovers;
}

function tryKill(kill: (pid: number, signal: NodeJS.Signals) => void, pid: number, signal: NodeJS.Signals): void {
  try {
    kill(pid, signal);
  } catch {
    // already exited
  }
}
