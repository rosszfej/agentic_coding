import type { ServerEvent, ServerEventType } from "@ac2/shared";

export type EventListener = (event: ServerEvent) => void;

/**
 * In-process pub/sub between server components and WebSocket clients.
 * From M3 on, publishers persist events (run_events, messages) before publishing,
 * so a reconnecting client can rebuild state over REST (SPEC §9.2).
 */
export class EventBus {
  private readonly listeners = new Set<EventListener>();

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(type: ServerEventType, projectId: string | null, payload: unknown): void {
    const event: ServerEvent = { type, projectId, ts: new Date().toISOString(), payload };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // One broken subscriber must not stop delivery to the others.
      }
    }
  }
}
