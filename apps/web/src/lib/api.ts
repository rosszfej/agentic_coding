import type { z } from "zod";
import { ApiError } from "@ac2/shared";

/** Non-2xx response, carrying the server's `ApiError` body when it sent one. */
export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiError | null,
  ) {
    super(body?.message ?? `Request failed with status ${status}`);
    this.name = "ApiRequestError";
  }
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * Typed fetch against `/api`. Responses are validated with the shared zod schema,
 * so a server/client contract drift fails loudly at the boundary instead of deep in the UI.
 */
export async function apiRequest<S extends z.ZodType>(
  method: Method,
  path: string,
  responseSchema: S,
  body?: unknown,
): Promise<z.infer<S>> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const parsed = ApiError.safeParse(json);
    throw new ApiRequestError(res.status, parsed.success ? parsed.data : null);
  }
  return responseSchema.parse(json);
}

/** POST a binary body (e.g. a zip) and validate the JSON response. */
export async function apiUpload<S extends z.ZodType>(path: string, responseSchema: S, body: Blob, contentType: string): Promise<z.infer<S>> {
  const res = await fetch(`/api${path}`, { method: "POST", headers: { "content-type": contentType }, body });
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const parsed = ApiError.safeParse(json);
    throw new ApiRequestError(res.status, parsed.success ? parsed.data : null);
  }
  return responseSchema.parse(json);
}

/** Human-readable error incl. validation details (e.g. skill frontmatter problems). */
export function errorText(err: Error): string {
  if (err instanceof ApiRequestError && Array.isArray(err.body?.details)) {
    const details = (err.body.details as unknown[]).map((d) => {
      if (typeof d === "string") return d;
      const item = (d ?? {}) as { path?: unknown; message?: unknown };
      if (typeof item.message === "string") return typeof item.path === "string" && item.path ? `${item.path}: ${item.message}` : item.message;
      return JSON.stringify(d);
    });
    return `${err.message}: ${details.join("; ")}`;
  }
  return err.message;
}
