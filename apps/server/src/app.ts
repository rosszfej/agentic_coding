import { existsSync } from "node:fs";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import type { AppContext } from "./context.js";
import { registerErrorHandler, sendNotFound } from "./http/errors.js";
import { projectRoutes } from "./http/routes/projects.js";
import { settingsRoutes } from "./http/routes/settings.js";
import { systemRoutes } from "./http/routes/system.js";
import { wsRoutes } from "./http/ws.js";

export interface BuildAppOptions {
  /** Serve the built web UI from config.webDist (production). Off in dev/tests. */
  serveWeb?: boolean;
}

/** Composes the HTTP app from an explicit context; no I/O besides what ctx does. */
export async function buildApp(ctx: AppContext, opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  // Fastify's default serializers never log request bodies, which matters because
  // PUT /api/settings carries credentials. Keep it that way when adding log hooks.
  const app = Fastify({ loggerInstance: ctx.log });

  registerErrorHandler(app);
  await app.register(fastifyWebsocket);
  await app.register(wsRoutes(ctx));

  await app.register(
    async (api) => {
      await api.register(systemRoutes(ctx));
      await api.register(settingsRoutes(ctx));
      await api.register(projectRoutes(ctx));
      // M3+: messages, approvals, fix-rounds, files, git, preview, skills, agents
    },
    { prefix: "/api" },
  );

  // Exactly one not-found handler: JSON 404 for the API, index.html for client-side routes.
  const serveWeb = opts.serveWeb === true && existsSync(ctx.config.webDist);
  if (serveWeb) await app.register(fastifyStatic, { root: ctx.config.webDist, wildcard: false });
  app.setNotFoundHandler((req, reply) => {
    const isSpaRoute = serveWeb && req.method === "GET" && !req.url.startsWith("/api/") && req.url !== "/ws";
    return isSpaRoute ? reply.sendFile("index.html") : sendNotFound(req, reply);
  });

  return app;
}
