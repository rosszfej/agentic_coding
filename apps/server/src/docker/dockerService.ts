import Docker from "dockerode";
import type { DockerStatusResponse } from "@ac2/shared";

export const WORKSPACE_IMAGE = "ac2-workspace:latest";

export interface DockerService {
  status(): Promise<DockerStatusResponse>;
}

/**
 * Thin wrapper over dockerode. M1 only reports status; container lifecycle,
 * image build and `docker exec` for the runner arrive in M2.
 * Connection follows DOCKER_HOST, else the default local socket.
 */
export class DockerodeService implements DockerService {
  constructor(private readonly docker: Docker = new Docker()) {}

  async status(): Promise<DockerStatusResponse> {
    try {
      const version = await withTimeout(this.docker.version(), 3000);
      const present = await this.docker
        .getImage(WORKSPACE_IMAGE)
        .inspect()
        .then(() => true)
        .catch(() => false);
      return {
        available: true,
        version: version.Version,
        workspaceImage: { name: WORKSPACE_IMAGE, present },
      };
    } catch (err) {
      return {
        available: false,
        version: null,
        workspaceImage: { name: WORKSPACE_IMAGE, present: false },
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
