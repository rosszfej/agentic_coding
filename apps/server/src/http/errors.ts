import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ZodError, type z } from "zod";
import type { ApiError } from "@ac2/shared";

/** Expected, user-facing failure with an HTTP status and stable error code. */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/** Validates a request part against a shared zod schema; throws ZodError → 400. */
export function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  return schema.parse(value);
}

/** Maps every error to the shared `ApiError` body; internals are logged, not returned. */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | Error, req, reply) => {
    let status = 500;
    let body: ApiError = { error: "internal_error", message: "Internal server error" };

    if (err instanceof ZodError) {
      status = 400;
      body = {
        error: "validation_error",
        message: "Request validation failed",
        details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      };
    } else if (err instanceof HttpError) {
      status = err.statusCode;
      body = { error: err.code, message: err.message, details: err.details };
    } else if ("statusCode" in err && typeof err.statusCode === "number" && err.statusCode < 500) {
      status = err.statusCode;
      body = { error: err.code ?? "bad_request", message: err.message };
    }

    if (status >= 500) req.log.error({ err }, "request failed");
    void reply.status(status).send(body);
  });
}

export function sendNotFound(req: FastifyRequest, reply: FastifyReply): FastifyReply {
  const body: ApiError = { error: "not_found", message: `No route for ${req.method} ${req.url}` };
  return reply.status(404).send(body);
}
