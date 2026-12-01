import type Docker from "dockerode";
import type { DockerBuildState, DockerStatusResponse } from "@ac2/shared";
import { WORKSPACE_IMAGE } from "./client.js";
import type { WorkspaceImageBuilder } from "./imageBuilder.js";

export interface DockerService {
  status(): Promise<DockerStatusResponse>;
  /** Starts building the workspace image; false if a build is already running. */
  buildImage(): boolean;
}

export class DockerodeService implements DockerService {
  constructor(
    private readonly docker: Docker,
    private readonly builder: WorkspaceImageBuilder,
  ) {}

  buildImage(): boolean {
    return this.builder.start();
  }

  async status(): Promise<DockerStatusResponse> {
    const build: DockerBuildState = this.builder.status();
    try {
      const version = await withTimeout(this.docker.version(), 3000);
      const present = await this.docker
        .getImage(WORKSPACE_IMAGE)
        .inspect()
        .then(() => true)
        .catch(() => false);
      return { available: true, version: version.Version, workspaceImage: { name: WORKSPACE_IMAGE, present }, build };
    } catch (err) {
      return {
        available: false,
        version: null,
        workspaceImage: { name: WORKSPACE_IMAGE, present: false },
        build,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Docker did not respond within ${ms} ms`)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}
