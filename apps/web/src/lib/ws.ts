import { ServerEvent, type ClientMessage } from "@ac2/shared";

type Listener = (event: ServerEvent) => void;

/**
 * One WebSocket for the whole app (SPEC §9.2). Components subscribe per project; the socket
 * reconnects with backoff, re-sends subscriptions and tells listeners to resync over REST
 * (events are persisted server-side, so nothing is lost across a reconnect).
 */
class LiveSocket {
  private ws: WebSocket | null = null;
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly reconnectListeners = new Set<() => void>();
  private retry = 0;
  private everConnected = false;

  subscribe(projectId: string, listener: Listener): () => void {
    let set = this.listeners.get(projectId);
    if (!set) {
      this.listeners.set(projectId, (set = new Set()));
      this.send({ type: "subscribe", projectId });
    }
    set.add(listener);
    this.ensure();
    return () => {
      set.delete(listener);
      if (set.size === 0) {
        this.listeners.delete(projectId);
        this.send({ type: "unsubscribe", projectId });
      }
    };
  }

  onReconnect(listener: () => void): () => void {
    this.reconnectListeners.add(listener);
    return () => this.reconnectListeners.delete(listener);
  }

  private ensure(): void {
    if (this.ws || typeof WebSocket === "undefined") return;
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      for (const projectId of this.listeners.keys()) this.send({ type: "subscribe", projectId });
      if (this.everConnected) for (const l of this.reconnectListeners) l();
      this.everConnected = true;
    };
    ws.onmessage = (msg) => {
      const parsed = ServerEvent.safeParse(JSON.parse(String(msg.data)));
      if (!parsed.success) return;
      const e = parsed.data;
      const targets = e.projectId === null ? [...this.listeners.values()].flatMap((s) => [...s]) : [...(this.listeners.get(e.projectId) ?? [])];
      for (const l of targets) l(e);
    };
    ws.onclose = () => {
      this.ws = null;
      if (this.listeners.size === 0) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.ensure(), delay);
    };
  }

  private send(msg: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }
}

export const liveSocket = new LiveSocket();
