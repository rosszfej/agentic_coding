import { PassThrough, type Readable } from "node:stream";
import type Docker from "dockerode";
import type { FastifyBaseLogger } from "fastify";
import type { ContainerLimits } from "@ac2/shared";
import { CONTAINER_ROLES, containerName, WORKSPACE_IMAGE, type ContainerRole } from "./client.js";

export interface WorkspaceTarget {
  projectId: string;
  /** Host folder bind-mounted at /workspace. */
  dir: string;
  /** Which of the project's containers; default: the workspace the agents run in. */
  role?: ContainerRole;
}

export interface ExecHandle {
  stdout: Readable;
  stderr: Readable;
  /** Resolves with the exit code once the process has ended (null if unknown). */
  done: Promise<number | null>;
}

export interface ExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export interface ContainerInfo {
  containerId: string;
  /** Host port of the dev server (container 5173), kept on the project row. */
  previewPort: number | null;
  /** Container port → published host port on 127.0.0.1. */
  ports: Record<string, number>;
}

/**
 * Everything the server does with workspace containers. Services depend on this interface
 * only, so their tests run without Docker. Every command runs as the unprivileged `ac2` user.
 */
export interface WorkspaceRuntime {
  ensureRunning(target: WorkspaceTarget): Promise<ContainerInfo>;
  /** Current state without starting anything; null if the container does not exist. */
  inspect(target: WorkspaceTarget): Promise<(ContainerInfo & { running: boolean }) | null>;
  /** Runs ac2-runner for one run; `env` must hold only what the run needs (never a real credential). */
  execRunner(target: WorkspaceTarget, runId: string, stdin: string, env: Record<string, string>): Promise<ExecHandle>;
  /** Short command inside the container (e.g. git), output collected. */
  exec(target: WorkspaceTarget, argv: string[]): Promise<ExecResult>;
  /** Starts a long-lived command (e.g. the preview dev server) and returns immediately. */
  execDetached(target: WorkspaceTarget, argv: string[]): Promise<void>;
  /** Sends a signal to the runner process of `runId` (and its children). */
  signalRun(target: WorkspaceTarget, runId: string, signal: "TERM" | "KILL"): Promise<void>;
  /** Removes every container of the project (workspace and preview). */
  remove(projectId: string): Promise<void>;
  /** Stops containers idle longer than the limit (called periodically); returns their names. */
  stopIdle(idleMinutes: number): Promise<string[]>;
}

export interface ProxyEndpoint {
  /** Name the container uses for the host, e.g. host.docker.internal. */
  containerHost: string;
  port: number;
  /** Per-project secret for Proxy-Authorization (see ContainerAuth). */
  secretFor(projectId: string): string;
}

const PREVIEW_PORTS = ["5173/tcp", "3000/tcp"] as const;
const RUNNER_ENTRY = "/opt/ac2-runner/index.js";
const EXEC_USER = "ac2";
const READY_FILE = "/run/ac2/firewall-ready";
const READY_TIMEOUT_MS = 20_000;
/**
 * The entrypoint needs these to install the firewall and drop to `ac2`; it then removes them
 * from its own bounding set. Exec'd processes run as a non-root user and hold none.
 */
const ENTRYPOINT_CAPS = ["NET_ADMIN", "NET_RAW", "SETUID", "SETGID", "SETPCAP"];

const nameOf = (target: WorkspaceTarget) => containerName(target.projectId, target.role);

/**
 * Docker (OrbStack) implementation: one long-lived workspace container per project, plus a
 * preview container once the user starts the preview (SPEC §4.4). Activity is tracked per container.
 */
export class DockerWorkspaceRuntime implements WorkspaceRuntime {
  private readonly activeExecs = new Map<string, number>();
  private readonly lastActivity = new Map<string, number>();

  constructor(
    private readonly docker: Docker,
    private readonly limits: () => ContainerLimits,
    private readonly proxy: ProxyEndpoint,
    private readonly log: FastifyBaseLogger,
  ) {}

  private get proxyLabel(): string {
    return `${this.proxy.containerHost}:${this.proxy.port}`;
  }

  async ensureRunning(target: WorkspaceTarget): Promise<ContainerInfo> {
    this.lastActivity.set(nameOf(target), Date.now());
    const container = this.docker.getContainer(nameOf(target));
    let info = await container.inspect().catch((err: { statusCode?: number }) => {
      if (err.statusCode === 404) return null;
      throw err;
    });

    // Recreate an idle container whose image or proxy endpoint is outdated (e.g. after an image
    // rebuild it would still run the old runner). The project folder is a bind mount: nothing is lost.
    if (info && (this.activeExecs.get(nameOf(target)) ?? 0) === 0) {
      const current = await this.docker.getImage(WORKSPACE_IMAGE).inspect();
      if (info.Image !== current.Id || info.Config.Labels?.["ac2.proxy"] !== this.proxyLabel) {
        this.log.info({ projectId: target.projectId, container: nameOf(target) }, "container outdated, recreating");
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
      await this.waitForFirewall(target);
      info = await container.inspect();
      this.log.info({ projectId: target.projectId, container: nameOf(target) }, "container started");
    }
    return portsOf(info);
  }

  async inspect(target: WorkspaceTarget): Promise<(ContainerInfo & { running: boolean }) | null> {
    const info = await this.docker
      .getContainer(nameOf(target))
      .inspect()
      .catch((err: { statusCode?: number }) => {
        if (err.statusCode === 404) return null;
        throw err;
      });
    if (!info) return null;
    return { ...portsOf(info), running: info.State.Running };
  }

  private async create(target: WorkspaceTarget): Promise<void> {
    const l = this.limits();
    const { containerHost, port } = this.proxy;
    const proxyUrl = `http://${encodeURIComponent(target.projectId)}:${encodeURIComponent(this.proxy.secretFor(target.projectId))}@${containerHost}:${port}`;
    const noProxy = `localhost,127.0.0.1,${containerHost}`;
    await this.docker.createContainer({
      name: nameOf(target),
      Image: WORKSPACE_IMAGE,
      WorkingDir: "/workspace",
      Labels: { "ac2.project": target.projectId, "ac2.role": target.role ?? "workspace", "ac2.proxy": this.proxyLabel },
      Env: [
        `AC2_PROXY_HOST=${containerHost}`,
        `AC2_PROXY_PORT=${port}`,
        // All egress goes through the ac2 proxy; the firewall drops anything else (SPEC §4.4).
        `HTTP_PROXY=${proxyUrl}`,
        `HTTPS_PROXY=${proxyUrl}`,
        `http_proxy=${proxyUrl}`,
        `https_proxy=${proxyUrl}`,
        `NO_PROXY=${noProxy}`,
        `no_proxy=${noProxy}`,
      ],
      ExposedPorts: Object.fromEntries(PREVIEW_PORTS.map((p) => [p, {}])),
      HostConfig: {
        // The ONLY mount: the project folder. No docker socket, no host home (SPEC §4.4).
        Binds: [`${target.dir}:/workspace`],
        NanoCpus: Math.round(l.cpus * 1e9),
        Memory: l.memoryMb * 1024 * 1024,
        PidsLimit: l.pids,
        Init: true,
        CapDrop: ["ALL"],
        CapAdd: ENTRYPOINT_CAPS,
        SecurityOpt: ["no-new-privileges"],
        ...(containerHost === "host.docker.internal" ? { ExtraHosts: ["host.docker.internal:host-gateway"] } : {}),
        PortBindings: Object.fromEntries(PREVIEW_PORTS.map((p) => [p, [{ HostIp: "127.0.0.1", HostPort: "" }]])),
      },
    });
    this.log.info({ projectId: target.projectId, container: nameOf(target) }, "container created");
  }

  /** Fail closed: no command runs before the entrypoint has installed the firewall. */
  private async waitForFirewall(target: WorkspaceTarget): Promise<void> {
    const container = this.docker.getContainer(nameOf(target));
    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const info = await container.inspect();
      if (!info.State.Running) {
        const logs = (await container.logs({ stdout: true, stderr: true, tail: 20 })).toString("utf8").trim();
        throw new Error(`workspace container stopped during start (firewall setup failed?): ${logs.slice(-500)}`);
      }
      if ((await this.exec(target, ["test", "-f", READY_FILE])).exitCode === 0) return;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error("workspace container did not finish firewall setup in time");
  }

  async exec(target: WorkspaceTarget, argv: string[]): Promise<ExecResult> {
    const container = this.docker.getContainer(nameOf(target));
    const exec = await container.exec({ Cmd: argv, User: EXEC_USER, WorkingDir: "/workspace", AttachStdout: true, AttachStderr: true });
    const stream = await exec.start({});
    const out = new PassThrough();
    const err = new PassThrough();
    const chunks = { out: [] as Buffer[], err: [] as Buffer[] };
    out.on("data", (c: Buffer) => chunks.out.push(c));
    err.on("data", (c: Buffer) => chunks.err.push(c));
    this.docker.modem.demuxStream(stream, out, err);
    await new Promise<void>((resolve) => {
      stream.once("end", () => resolve());
      stream.once("error", () => resolve());
    });
    // The preview has no runs to keep it awake: the open Preview tab polling its status does.
    if (target.role === "preview") this.lastActivity.set(nameOf(target), Date.now());
    const { ExitCode } = await exec.inspect();
    return { exitCode: ExitCode ?? null, stdout: Buffer.concat(chunks.out).toString("utf8"), stderr: Buffer.concat(chunks.err).toString("utf8") };
  }

  async execDetached(target: WorkspaceTarget, argv: string[]): Promise<void> {
    const container = this.docker.getContainer(nameOf(target));
    const exec = await container.exec({ Cmd: argv, User: EXEC_USER, WorkingDir: "/workspace" });
    await exec.start({ Detach: true });
    this.lastActivity.set(nameOf(target), Date.now());
  }

  async execRunner(target: WorkspaceTarget, runId: string, stdin: string, env: Record<string, string>): Promise<ExecHandle> {
    const container = this.docker.getContainer(nameOf(target));
    const exec = await container.exec({
      Cmd: ["node", RUNNER_ENTRY, "--run-id", runId],
      Env: Object.entries(env).map(([k, v]) => `${k}=${v}`),
      User: EXEC_USER,
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      WorkingDir: "/workspace",
    });
    const stream = await exec.start({ hijack: true, stdin: true });
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    this.docker.modem.demuxStream(stream, stdout, stderr);

    const key = nameOf(target);
    this.activeExecs.set(key, (this.activeExecs.get(key) ?? 0) + 1);
    const done = new Promise<number | null>((resolve) => {
      const finish = () => {
        stream.end();
        stdout.end();
        stderr.end();
        this.activeExecs.set(key, Math.max(0, (this.activeExecs.get(key) ?? 1) - 1));
        this.lastActivity.set(key, Date.now());
        exec.inspect().then(
          (i) => resolve(i.ExitCode ?? null),
          () => resolve(null),
        );
      };
      stream.once("end", finish);
      stream.once("error", finish);
    });

    // stdin carries the RunRequest as one line and stays open until the runner exits: a named
    // pipe (Docker on Windows) has no half-close, so ending it here would drop stdout too.
    stream.write(`${stdin}\n`);
    return { stdout, stderr, done };
  }

  async signalRun(target: WorkspaceTarget, runId: string, signal: "TERM" | "KILL"): Promise<void> {
    // `--run-id <id>` is in the runner's argv precisely so it can be targeted here. The pattern
    // omits the leading dashes so pkill does not parse it as an option.
    await this.exec(target, ["pkill", `-${signal}`, "-f", `run-id ${runId}`]);
  }

  async remove(projectId: string): Promise<void> {
    for (const role of CONTAINER_ROLES) {
      const name = containerName(projectId, role);
      await this.docker
        .getContainer(name)
        .remove({ force: true })
        .catch((err: { statusCode?: number }) => {
          if (err.statusCode !== 404) throw err;
        });
      this.activeExecs.delete(name);
      this.lastActivity.delete(name);
    }
  }

  async stopIdle(idleMinutes: number): Promise<string[]> {
    const containers = await this.docker.listContainers({ filters: { label: ["ac2.project"], status: ["running"] } });
    const stopped: string[] = [];
    for (const c of containers) {
      const projectId = c.Labels["ac2.project"];
      if (!projectId) continue;
      // Containers created before the preview container existed have no role label.
      const name = containerName(projectId, c.Labels["ac2.role"] === "preview" ? "preview" : "workspace");
      if ((this.activeExecs.get(name) ?? 0) > 0) continue;
      const last = this.lastActivity.get(name) ?? 0; // unknown (e.g. after restart) = idle
      if (Date.now() - last < idleMinutes * 60_000) continue;
      await this.docker.getContainer(c.Id).stop({ t: 10 }).catch(() => undefined);
      stopped.push(name);
    }
    if (stopped.length) this.log.info({ containers: stopped }, "stopped idle containers");
    return stopped;
  }
}

function portsOf(info: Docker.ContainerInspectInfo): ContainerInfo {
  const ports: Record<string, number> = {};
  for (const p of PREVIEW_PORTS) {
    const host = info.NetworkSettings.Ports?.[p]?.[0]?.HostPort;
    if (host) ports[p.split("/")[0]!] = Number(host);
  }
  return { containerId: info.Id, previewPort: ports["5173"] ?? null, ports };
}
