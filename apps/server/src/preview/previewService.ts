import type { PreviewStatus } from "@ac2/shared";
import type { WorkspaceRuntime, WorkspaceTarget } from "../docker/workspaceRuntime.js";
import { HttpError } from "../http/errors.js";

const PID_FILE = "/tmp/ac2-preview.pid";
const LOG_FILE = "/tmp/ac2-preview.log";

/**
 * Preview (SPEC §9.1): runs the app's `pnpm dev` in the project's preview container, in its
 * own session/process group so Stop can end it together with every child (vite, node …).
 *
 * The preview container is a second container on the same project folder. Its ports 5173
 * and 3000 are its own, so the preview keeps running while an agent or the tester starts and
 * stops servers on the same ports in the workspace container. Published on 127.0.0.1 only.
 */
export class PreviewService {
  constructor(private readonly runtime: WorkspaceRuntime) {}

  start(project: WorkspaceTarget): Promise<PreviewStatus> {
    return this.startIn({ ...project, role: "preview" });
  }

  stop(project: WorkspaceTarget): Promise<PreviewStatus> {
    return this.stopIn({ ...project, role: "preview" });
  }

  /** Read-only: never starts the container just because someone looks at the tab. */
  status(project: WorkspaceTarget): Promise<PreviewStatus> {
    return this.statusOf({ ...project, role: "preview" });
  }

  private async startIn(target: WorkspaceTarget): Promise<PreviewStatus> {
    await this.runtime.ensureRunning(target);
    const hasDev = await this.runtime.exec(target, ["node", "-e", "process.exit(require('./package.json').scripts?.dev ? 0 : 1)"]);
    if (hasDev.exitCode !== 0) throw new HttpError(409, "no_dev_script", "The project has no package.json with a `dev` script yet");
    if (!(await this.isRunning(target))) {
      await this.runtime.execDetached(target, [
        "setsid", "sh", "-c", `echo $$ > ${PID_FILE}; exec pnpm dev > ${LOG_FILE} 2>&1`,
      ]);
    }
    return this.statusOf(target);
  }

  private async stopIn(target: WorkspaceTarget): Promise<PreviewStatus> {
    if (!(await this.runtime.inspect(target))?.running) return this.statusOf(target); // nothing to stop
    // Negative pid = the whole process group started by setsid.
    await this.runtime.exec(target, ["sh", "-c", `[ -f ${PID_FILE} ] && kill -TERM -- -"$(cat ${PID_FILE})"; rm -f ${PID_FILE}`]);
    return this.statusOf(target);
  }

  private async statusOf(target: WorkspaceTarget): Promise<PreviewStatus> {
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
