import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type Docker from "dockerode";
import type { FastifyBaseLogger } from "fastify";
import type { DockerBuildState } from "@ac2/shared";
import { WORKSPACE_IMAGE } from "./client.js";

const exec = promisify(execFile);
const LOG_TAIL = 60;
const DOCKERFILE = "docker/workspace.Dockerfile";
const RUNNER_BUNDLE = "packages/runner/dist/index.js";
const ENTRYPOINT = "docker/workspace-entrypoint.sh";

/**
 * Builds `ac2-workspace` (SPEC §4.4). One build at a time; progress is kept in memory and
 * exposed via GET /api/docker/status. The runner is bundled first so the image always
 * contains the runner that matches this server checkout.
 */
export class WorkspaceImageBuilder {
  private state: DockerBuildState = { state: "idle", startedAt: null, finishedAt: null, error: null, logTail: [] };

  constructor(
    private readonly docker: Docker,
    private readonly repoRoot: string,
    private readonly log: FastifyBaseLogger,
    private readonly ids: { uid: number; gid: number } = {
      uid: process.getuid?.() ?? 1000,
      gid: process.getgid?.() ?? 1000,
    },
  ) {}

  status(): DockerBuildState {
    return structuredClone(this.state);
  }

  /** Starts a build in the background; returns false if one is already running. */
  start(): boolean {
    if (this.state.state === "building") return false;
    this.state = { state: "building", startedAt: new Date().toISOString(), finishedAt: null, error: null, logTail: [] };
    void this.build().then(
      () => this.finish(null),
      (err: unknown) => this.finish(err instanceof Error ? err.message : String(err)),
    );
    return true;
  }

  /** Builds and resolves when done (used by start() and the CLI). */
  async build(): Promise<void> {
    this.append("bundling ac2-runner…");
    await exec(process.execPath, ["build.mjs"], { cwd: resolve(this.repoRoot, "packages/runner") });
    const sdkVersion = readFileSync(resolve(this.repoRoot, "packages/runner/dist/sdk-version.txt"), "utf8").trim();
    this.append(`building ${WORKSPACE_IMAGE} (agent sdk ${sdkVersion}, uid ${this.ids.uid}, gid ${this.ids.gid})…`);

    const stream = await this.docker.buildImage(
      { context: this.repoRoot, src: [DOCKERFILE, RUNNER_BUNDLE, ENTRYPOINT] },
      {
        t: WORKSPACE_IMAGE,
        dockerfile: DOCKERFILE,
        buildargs: { UID: String(this.ids.uid), GID: String(this.ids.gid), SDK_VERSION: sdkVersion },
        rm: true,
      },
    );

    await new Promise<void>((resolveBuild, reject) => {
      this.docker.modem.followProgress(
        stream,
        (err: Error | null, output: { error?: string }[]) => {
          const failed = err?.message ?? output.find((o) => o.error)?.error;
          if (failed) reject(new Error(failed));
          else resolveBuild();
        },
        (event: { stream?: string; status?: string; error?: string }) => {
          const line = (event.stream ?? event.status ?? event.error ?? "").trimEnd();
          if (line) this.append(line);
        },
      );
    });
  }

  private append(line: string): void {
    this.state.logTail.push(...line.split("\n"));
    if (this.state.logTail.length > LOG_TAIL) this.state.logTail.splice(0, this.state.logTail.length - LOG_TAIL);
  }

  private finish(error: string | null): void {
    this.state.state = error ? "failed" : "succeeded";
    this.state.error = error;
    this.state.finishedAt = new Date().toISOString();
    if (error) this.log.error({ error }, "workspace image build failed");
    else this.log.info("workspace image built");
  }
}
