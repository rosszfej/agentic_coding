import { z } from "zod";

/**
 * WebSocket protocol (SPEC §9.2).
 * Server → client messages are `ServerEvent`; client → server are `ClientMessage`.
 * Payloads (see the M3 payload types below; the rest are tightened as their milestones land):
 *   chat.delta          { turnId, text }            streamed assistant text
 *   chat.message        ChatMessage                 persisted message (user / assistant / system)
 *   run.started/finished Run;  run.event { runId, seq, type, payload, ts }
 *   approval.requested/resolved  Approval
 *   phase.changed       Project
 *   orchestrator.status ProjectLiveStatus
 */
export const SERVER_EVENT_TYPES = [
  "chat.delta",
  "chat.message",
  "run.queued",
  "run.started",
  "run.event",
  "run.finished",
  "approval.requested",
  "approval.resolved",
  "phase.changed",
  "files.changed",
  "test.report",
  "container.status",
  "orchestrator.status",
  "error",
] as const;
export const ServerEventType = z.enum(SERVER_EVENT_TYPES);
export type ServerEventType = z.infer<typeof ServerEventType>;

export const ServerEvent = z.object({
  type: ServerEventType,
  /** null for global events (e.g. settings / docker errors). */
  projectId: z.string().nullable(),
  ts: z.string(),
  payload: z.unknown(),
});
export type ServerEvent = z.infer<typeof ServerEvent>;

export const ClientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("subscribe"), projectId: z.string() }),
  z.object({ type: z.literal("unsubscribe"), projectId: z.string() }),
  z.object({ type: z.literal("ping") }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

/** One NDJSON line written by ac2-runner on stdout (SPEC §4.3 step 5). */
export const RunnerLine = z.object({
  type: z.string(),
  runId: z.string(),
  ts: z.string(),
  payload: z.unknown(),
});
export type RunnerLine = z.infer<typeof RunnerLine>;

export const ChatDelta = z.object({ turnId: z.string(), text: z.string() });
export type ChatDelta = z.infer<typeof ChatDelta>;
