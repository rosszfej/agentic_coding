import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findRunProcesses, stopRunProcesses } from "../src/processes.js";

/** A fake /proc: pid → environ + cmdline. */
describe("leftover process cleanup", () => {
  let proc: string;
  const addProc = (pid: number, env: string[], cmd: string[]) => {
    mkdirSync(join(proc, String(pid)));
    writeFileSync(join(proc, String(pid), "environ"), env.join("\0") + "\0");
    writeFileSync(join(proc, String(pid), "cmdline"), cmd.join("\0") + "\0");
  };
  beforeEach(() => {
    proc = mkdtempSync(join(tmpdir(), "ac2-proc-"));
    addProc(1, ["PATH=/bin"], ["/sbin/docker-init"]);
    addProc(10, ["AC2_RUN_ID=run-a"], ["node", "/opt/ac2-runner/index.js"]); // the runner itself
    addProc(20, ["HOME=/home/ac2", "AC2_RUN_ID=run-a"], ["sh", "-c", "vite preview --port 4300"]); // forgotten server
    addProc(21, ["AC2_RUN_ID=run-b"], ["vitest"]); // a parallel run
    addProc(30, ["AC2_PREVIEW=1"], ["pnpm", "dev"]); // the user's preview
    addProc(31, ["AC2_RUN_ID=run-ab"], ["other"]); // prefix of another id must not match
    mkdirSync(join(proc, "self"));
  });
  afterEach(() => rmSync(proc, { recursive: true, force: true }));

  it("finds only this run's processes, never itself, a parallel run or the preview", () => {
    expect(findRunProcesses("run-a", { procRoot: proc, selfPid: 10 })).toEqual([{ pid: 20, command: "sh -c vite preview --port 4300" }]);
  });

  it("sends TERM, then KILL to what survived", async () => {
    const signals: string[] = [];
    const stopped = await stopRunProcesses("run-a", {
      procRoot: proc,
      selfPid: 10,
      graceMs: 1,
      kill: (pid, sig) => signals.push(`${pid}:${sig}`), // ignores TERM: still "alive" afterwards
    });
    expect(stopped.map((p) => p.pid)).toEqual([20]);
    expect(signals).toEqual(["20:SIGTERM", "20:SIGKILL"]);
  });

  it("is a no-op without /proc", async () => {
    expect(await stopRunProcesses("run-a", { procRoot: join(proc, "missing") })).toEqual([]);
  });
});
