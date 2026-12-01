import type { FastifyPluginAsync } from "fastify";
import type { DockerStatusResponse, HealthResponse } from "@ac2/shared";
import type { AppContext } from "../../context.js";

export const SERVER_VERSION = "0.1.0";

export const systemRoutes =
  (ctx: AppContext): FastifyPluginAsync =>
  async (app) => {
    app.get("/health", async (): Promise<HealthResponse> => ({ ok: true, version: SERVER_VERSION }));

    app.get("/docker/status", async (): Promise<DockerStatusResponse> => ctx.docker.status());
  };
