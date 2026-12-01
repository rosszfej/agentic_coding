import { existsSync } from "node:fs";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import type { AppContext } from "./context.js";
import { registerErrorHandler, sendNotFound } from "./http/errors.js";
import { registerRequestGuard } from "./http/guard.js";
import { observabilityRoutes } from "./http/routes/observability.js";
import { projectRoutes } from "./http/routes/projects.js";
import { settingsRoutes } from "./http/routes/settings.js";
import { skillRoutes } from "./http/routes/skills.js";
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
  registerRequestGuard(app, ctx.config.access);
  // Every mutating request is JSON (guard); body-less actions (stop, reset, …) send an empty
  // body, which the default parser would reject.
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    if (body === "") return done(null, undefined);
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(Object.assign(new Error("Body is not valid JSON"), { statusCode: 400, code: "invalid_json" }), undefined);
    }
  });
  await app.register(fastifyWebsocket);
  await app.register(wsRoutes(ctx));

  await app.register(
    async (api) => {
      await api.register(systemRoutes(ctx));
      await api.register(settingsRoutes(ctx));
      await api.register(projectRoutes(ctx));
      await api.register(observabilityRoutes(ctx));
      await api.register(skillRoutes(ctx));
    },
    { prefix: "/api" },
  );

  // Exactly one not-found handler: JSON 404 for the API, index.html for client-side routes.
  const serveWeb = opts.serveWeb === true && existsSync(ctx.config.webDist);
  if (serveWeb) {
    await app.register(fastifyStatic, {
      root: ctx.config.webDist,
      // Resolve files per request (not a snapshot at startup), so a rebuilt UI is served at once.
      wildcard: true,
      cacheControl: false,
      // index.html must always be revalidated: after a rebuild it points at new hashed assets,
      // and a cached copy would reference files that no longer exist (blank page).
      setHeaders: (res, path) => {
        res.header("cache-control", path.includes("/assets/") ? "public, max-age=31536000, immutable" : "no-cache");
      },
    });
  }
  app.setNotFoundHandler((req, reply) => {
    // Client-side routes get index.html; anything that looks like a file (e.g. a stale
    // /assets/*.js) gets a real 404, never HTML a browser would try to run as a script.
    const path = req.url.split("?")[0] ?? "";
    const looksLikeFile = /\.[a-z0-9]+$/i.test(path);
    const isSpaRoute = serveWeb && req.method === "GET" && !path.startsWith("/api/") && path !== "/ws" && !looksLikeFile;
    return isSpaRoute ? reply.header("cache-control", "no-cache").sendFile("index.html") : sendNotFound(req, reply);
  });

  return app;
}
