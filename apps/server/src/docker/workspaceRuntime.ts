import { PassThrough, type Readable } from "node:stream";
import type Docker from "dockerode";
import type { FastifyBaseLogger } from "fastify";
import type { ContainerLimits } from "@ac2/shared";
import { containerName, WORKSPACE_IMAGE } from "./client.js";

export interface WorkspaceTarget {
  projectId: string;
  /** Host folder bind-mounted at /workspace. */
  dir: string;
}

export interface ExecHandle {
  stdout: Readable;
  stderr: Readable;
  /** Resolves with the exit code once the process has ended (null if unknown). */
  done: Promise<number | null>;
}

export interface ContainerInfo {
  containerId: string;
  previewPort: number | null;
}

/**
 * Everything the server does with workspace containers. RunService depends on this
 * interface only, so its tests run without Docker.
 */
export interface WorkspaceRuntime {
  ensureRunning(target: WorkspaceTarget): Promise<ContainerInfo>;
  /** Runs ac2-runner for one run; `env` must contain only what the run needs (the credential). */
  execRunner(target: WorkspaceTarget, runId: string, stdin: string, env: Record<string, string>): Promise<ExecHandle>;
  /** Sends a signal to the runner process of `runId` (and its children). */
  signalRun(target: WorkspaceTarget, runId: string, signal: "TERM" | "KILL"): Promise<void>;
  remove(projectId: string): Promise<void>;
  /** Stops containers idle longer than the limit (called periodically). */
  stopIdle(idleMinutes: number): Promise<string[]>;
}

const PREVIEW_PORTS = ["5173/tcp", "3000/tcp"] as const;
const RUNNER_ENTRY = "/opt/ac2-runner/index.js";

/** Docker (OrbStack) implementation, one long-lived container per project (SPEC §4.4). */
export class DockerWorkspaceRuntime implements WorkspaceRuntime {
  private readonly activeExecs = new Map<string, number>();
  private readonly lastActivity = new Map<string, number>();

  constructor(
    private readonly docker: Docker,
    private readonly limits: () => ContainerLimits,
    private readonly log: FastifyBaseLogger,
    private readonly ids = { uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 },
  ) {}

  async ensureRunning(target: WorkspaceTarget): Promise<ContainerInfo> {
    this.lastActivity.set(target.projectId, Date.now());
    const container = this.docker.getContainer(containerName(target.projectId));
    let info = await container.inspect().catch((err: { statusCode?: number }) => {
      if (err.statusCode === 404) return null;
      throw err;
    });
    // After an image rebuild, an existing container still runs the old image (and old runner).
    // Recreate it when idle; the project folder is a bind mount, so nothing is lost.
    if (info && (this.activeExecs.get(target.projectId) ?? 0) === 0) {
      const current = await this.docker.getImage(WORKSPACE_IMAGE).inspect();
      if (info.Image !== current.Id) {
        this.log.info({ projectId: target.projectId }, "workspace image changed, recreating container");
        await container.remove({ force: true });
        info = null;
      }
    }
    if (!info) {
      await this.create(target);
      info = await container.inspect();
    }
    if (!info.State.Running) {
      await container.start();
      info = await container.inspect();
      this.log.info({ projectId: target.projectId }, "workspace container started");
    }
    const port = info.NetworkSettings.Ports?.["5173/tcp"]?.[0]?.HostPort;
    return { containerId: info.Id, previewPort: port ? Number(port) : null };
  }

  private async create(target: WorkspaceTarget): Promise<void> {
    const l = this.limits();
    await this.docker.createContainer({
      name: containerName(target.projectId),
      Image: WORKSPACE_IMAGE,
      User: `${this.ids.uid}:${this.ids.gid}`,
      WorkingDir: "/workspace",
      Labels: { "ac2.project": target.projectId },
      ExposedPorts: Object.fromEntries(PREVIEW_PORTS.map((p) => [p, {}])),
      HostConfig: {
        // The ONLY mount: the project folder. No docker socket, no host home (SPEC §4.4).
        Binds: [`${target.dir}:/workspace`],
        NanoCpus: Math.round(l.cpus * 1e9),
        Memory: l.memoryMb * 1024 * 1024,
        PidsLimit: l.pids,
        Init: true,
        CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges"],
        PortBindings: Object.fromEntries(PREVIEW_PORTS.map((p) => [p, [{ HostIp: "127.0.0.1", HostPort: "" }]])),
      },
    });
    this.log.info({ projectId: target.projectId }, "workspace container created");
  }

  async execRunner(target: WorkspaceTarget, runId: string, stdin: string, env: Record<string, string>): Promise<ExecHandle> {
    const container = this.docker.getContainer(containerName(target.projectId));
    const exec = await container.exec({
      Cmd: ["node", RUNNER_ENTRY, "--run-id", runId],
      Env: Object.entries(env).map(([k, v]) => `${k}=${v}`),
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      WorkingDir: "/workspace",
    });
    const stream = await exec.start({ hijack: true, stdin: true });
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    this.docker.modem.demuxStream(stream, stdout, stderr);

    this.activeExecs.set(target.projectId, (this.activeExecs.get(target.projectId) ?? 0) + 1);
    const done = new Promise<number | null>((resolve) => {
      const finish = () => {
        stdout.end();
        stderr.end();
        this.activeExecs.set(target.projectId, Math.max(0, (this.activeExecs.get(target.projectId) ?? 1) - 1));
        this.lastActivity.set(target.projectId, Date.now());
        exec.inspect().then(
          (i) => resolve(i.ExitCode ?? null),
          () => resolve(null),
        );
      };
      stream.once("end", finish);
      stream.once("error", finish);
    });

    // Credentials travel only in Env above; stdin carries the RunRequest, then is half-closed.
    stream.write(stdin);
    stream.end();
    return { stdout, stderr, done };
  }

  async signalRun(target: WorkspaceTarget, runId: string, signal: "TERM" | "KILL"): Promise<void> {
    const container = this.docker.getContainer(containerName(target.projectId));
    // `--run-id <id>` is in the runner's argv precisely so it can be targeted here. The pattern
    // omits the leading dashes so pkill does not parse it as an option.
    const exec = await container.exec({ Cmd: ["pkill", `-${signal}`, "-f", `run-id ${runId}`], AttachStdout: true, AttachStderr: true });
    const stream = await exec.start({});
    await new Promise<void>((resolve) => {
      stream.on("end", () => resolve());
      stream.on("error", () => resolve());
      stream.resume();
    });
  }

  async remove(projectId: string): Promise<void> {
    await this.docker
      .getContainer(containerName(projectId))
      .remove({ force: true })
      .catch((err: { statusCode?: number }) => {
        if (err.statusCode !== 404) throw err;
      });
    this.activeExecs.delete(projectId);
    this.lastActivity.delete(projectId);
  }

  async stopIdle(idleMinutes: number): Promise<string[]> {
    const containers = await this.docker.listContainers({ filters: { label: ["ac2.project"], status: ["running"] } });
    const stopped: string[] = [];
    for (const c of containers) {
      const projectId = c.Labels["ac2.project"];
      if (!projectId || (this.activeExecs.get(projectId) ?? 0) > 0) continue;
      const last = this.lastActivity.get(projectId) ?? 0; // unknown (e.g. after restart) = idle
      if (Date.now() - last < idleMinutes * 60_000) continue;
      await this.docker.getContainer(c.Id).stop({ t: 10 }).catch(() => undefined);
      stopped.push(projectId);
    }
    if (stopped.length) this.log.info({ projects: stopped }, "stopped idle workspace containers");
    return stopped;
  }
}
