import type { FastifyPluginAsync } from "fastify";
import type { DockerStatusResponse, HealthResponse } from "@ac2/shared";
import type { AppContext } from "../../context.js";
import { HttpError } from "../errors.js";

export const SERVER_VERSION = "0.1.0";

export const systemRoutes =
  (ctx: AppContext): FastifyPluginAsync =>
  async (app) => {
    app.get("/health", async (): Promise<HealthResponse> => ({ ok: true, version: SERVER_VERSION }));

    app.get("/docker/status", async (): Promise<DockerStatusResponse> => ctx.docker.status());

    /** Starts the build in the background; progress via GET /docker/status. */
    app.post("/docker/build-image", async (_req, reply) => {
      if (!ctx.docker.buildImage()) throw new HttpError(409, "build_in_progress", "A workspace image build is already running");
      return reply.status(202).send({ started: true });
    });
  };
