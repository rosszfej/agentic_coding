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
