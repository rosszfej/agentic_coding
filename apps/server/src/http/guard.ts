import type { FastifyInstance } from "fastify";
import type { ApiError } from "@ac2/shared";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Request guard for /api and /ws (SPEC §12.1 "API access"). There is no login, so this is what
 * stops other websites — and the generated app's preview — from driving ac2 through the
 * user's browser:
 * - Host must be one of the configured host:port values (defeats DNS rebinding);
 * - Origin, when present, must be the UI origin (cross-site fetch/WebSocket from any other page);
 * - mutating requests must be application/json (no "simple" cross-site form posts);
 * - no CORS headers are ever sent.
 */
export function registerRequestGuard(app: FastifyInstance, rules: { allowedHosts: string[]; allowedOrigins: string[] }): void {
  const hosts = new Set(rules.allowedHosts);
  const origins = new Set(rules.allowedOrigins);

  app.addHook("onRequest", async (req, reply) => {
    const path = req.url.split("?")[0] ?? "";
    if (!(path === "/ws" || path.startsWith("/api/"))) return; // static UI files need no guard

    const deny = (status: number, error: string, message: string) => {
      req.log.warn({ path, host: req.headers.host, origin: req.headers.origin, error }, "request blocked by guard");
      const body: ApiError = { error, message };
      return reply.status(status).send(body);
    };

    const host = (req.headers.host ?? "").toLowerCase();
    if (!hosts.has(host)) return deny(421, "host_not_allowed", "Host header not accepted");

    const origin = req.headers.origin;
    if (origin !== undefined && !origins.has(origin.toLowerCase())) return deny(403, "origin_not_allowed", "Cross-origin requests are not accepted");

    if (MUTATING.has(req.method)) {
      const type = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
      if (type !== "application/json") return deny(415, "json_required", "Mutating requests must be application/json");
    }
  });
}
