import Docker from "dockerode";
import type { Config } from "../config.js";

/** OrbStack exposes a standard Docker Engine socket, so dockerode talks to it directly. */
export function createDockerClient(config: Pick<Config, "dockerSocket">): Docker {
  return config.dockerSocket ? new Docker({ socketPath: config.dockerSocket }) : new Docker();
}

export const WORKSPACE_IMAGE = "ac2-workspace:latest";
/**
 * A project has up to two containers on the same project folder: the workspace, where the
 * agents run, and the preview, where only the user's dev server runs. Separate containers
 * mean separate ports, so a preview never collides with a server an agent or a test starts.
 */
export type ContainerRole = "workspace" | "preview";
export const CONTAINER_ROLES: readonly ContainerRole[] = ["workspace", "preview"];
export const containerName = (projectId: string, role: ContainerRole = "workspace") =>
  role === "preview" ? `ac2-preview-${projectId}` : `ac2-ws-${projectId}`;
