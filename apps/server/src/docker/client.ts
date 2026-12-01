import Docker from "dockerode";
import type { Config } from "../config.js";

/** OrbStack exposes a standard Docker Engine socket, so dockerode talks to it directly. */
export function createDockerClient(config: Pick<Config, "dockerSocket">): Docker {
  return config.dockerSocket ? new Docker({ socketPath: config.dockerSocket }) : new Docker();
}

export const WORKSPACE_IMAGE = "ac2-workspace:latest";
export const containerName = (projectId: string) => `ac2-ws-${projectId}`;
