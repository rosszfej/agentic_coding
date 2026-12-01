import type Docker from "dockerode";
import type { FastifyBaseLogger } from "fastify";
import { describe, expect, it } from "vitest";
import { containerName } from "../src/docker/client.js";
import { DockerWorkspaceRuntime } from "../src/docker/workspaceRuntime.js";

const log = { info: () => undefined } as unknown as FastifyBaseLogger;
const limits = () => ({ cpus: 2, memoryMb: 4096, pids: 512, idleStopMinutes: 30 });
const proxy = { containerHost: "host.docker.internal", port: 4311, secretFor: () => "s" };

/** Only what the calls under test touch; everything else would throw. */
function fakeDocker(containers: { Id: string; Labels: Record<string, string> }[] = []) {
  const calls: string[] = [];
  const docker = {
    getContainer: (name: string) => ({
      remove: async () => {
        calls.push(`remove ${name}`);
        if (name.startsWith("ac2-preview-")) throw Object.assign(new Error("no such container"), { statusCode: 404 });
      },
      stop: async () => void calls.push(`stop ${name}`),
      exec: async () => ({ start: async () => void calls.push(`exec ${name}`) }),
    }),
    listContainers: async () => containers,
  };
  return { calls, runtime: new DockerWorkspaceRuntime(docker as unknown as Docker, limits as never, proxy, log) };
}

describe("workspace and preview containers", () => {
  it("names the two containers of a project differently", () => {
    expect(containerName("p1")).toBe("ac2-ws-p1");
    expect(containerName("p1", "workspace")).toBe("ac2-ws-p1");
    expect(containerName("p1", "preview")).toBe("ac2-preview-p1");
  });

  it("removes both containers of a project and accepts that the preview was never created", async () => {
    const { calls, runtime } = fakeDocker();
    await runtime.remove("p1");
    expect(calls).toEqual(["remove ac2-ws-p1", "remove ac2-preview-p1"]);
  });

  it("stops an idle container but not the one that was just used, telling the roles apart", async () => {
    const { calls, runtime } = fakeDocker([
      { Id: "ws", Labels: { "ac2.project": "p1" } }, // created before the role label existed
      { Id: "pv", Labels: { "ac2.project": "p1", "ac2.role": "preview" } },
    ]);
    await runtime.execDetached({ projectId: "p1", dir: "/x", role: "preview" }, ["pnpm", "dev"]);
    expect(await runtime.stopIdle(30)).toEqual(["ac2-ws-p1"]);
    expect(calls).toEqual(["exec ac2-preview-p1", "stop ws"]);
  });
});
