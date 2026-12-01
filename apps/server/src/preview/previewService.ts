import type { PreviewStatus } from "@ac2/shared";
import type { WorkspaceRuntime, WorkspaceTarget } from "../docker/workspaceRuntime.js";
import { HttpError } from "../http/errors.js";

const PID_FILE = "/tmp/ac2-preview.pid";
const LOG_FILE = "/tmp/ac2-preview.log";

/**
 * Preview (SPEC §9.1): runs the app's `pnpm dev` in the project's container, in its own
 * session/process group so Stop can end it together with every child (vite, node …).
 * The container publishes 5173 and 3000 on 127.0.0.1 only.
 */
export class PreviewService {
  constructor(private readonly runtime: WorkspaceRuntime) {}

  async start(target: WorkspaceTarget): Promise<PreviewStatus> {
    await this.runtime.ensureRunning(target);
    const hasDev = await this.runtime.exec(target, ["node", "-e", "process.exit(require('./package.json').scripts?.dev ? 0 : 1)"]);
    if (hasDev.exitCode !== 0) throw new HttpError(409, "no_dev_script", "The project has no package.json with a `dev` script yet");
    if (!(await this.isRunning(target))) {
      await this.runtime.execDetached(target, [
        // AC2_PREVIEW marks the user's preview; agents are told never to stop it (node-ts-stack).
        "setsid", "env", "AC2_PREVIEW=1", "sh", "-c", `echo $$ > ${PID_FILE}; exec pnpm dev > ${LOG_FILE} 2>&1`,
      ]);
    }
    return this.status(target);
  }

  async stop(target: WorkspaceTarget): Promise<PreviewStatus> {
    if (!(await this.runtime.inspect(target))?.running) return this.status(target); // nothing to stop
    // Negative pid = the whole process group started by setsid.
    await this.runtime.exec(target, ["sh", "-c", `[ -f ${PID_FILE} ] && kill -TERM -- -"$(cat ${PID_FILE})"; rm -f ${PID_FILE}`]);
    return this.status(target);
  }

  /** Read-only: never starts the container just because someone looks at the tab. */
  async status(target: WorkspaceTarget): Promise<PreviewStatus> {
    const info = await this.runtime.inspect(target);
    if (!info?.running) return { running: false, urls: { dev: null, start: null }, logTail: [] };
    const log = await this.runtime.exec(target, ["sh", "-c", `tail -n 40 ${LOG_FILE} 2>/dev/null || true`]);
    const url = (port: number | null) => (port ? `http://127.0.0.1:${port}` : null);
    return {
      running: await this.isRunning(target),
      urls: { dev: url(info.ports["5173"] ?? null), start: url(info.ports["3000"] ?? null) },
      logTail: log.stdout.split("\n").filter(Boolean),
    };
  }

  private async isRunning(target: WorkspaceTarget): Promise<boolean> {
    const r = await this.runtime.exec(target, ["sh", "-c", `[ -f ${PID_FILE} ] && kill -0 -- -"$(cat ${PID_FILE})" 2>/dev/null`]);
    return r.exitCode === 0;
  }
}
