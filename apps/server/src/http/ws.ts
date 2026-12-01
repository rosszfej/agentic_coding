import type { FastifyPluginAsync } from "fastify";
import { ClientMessage, type ServerEvent } from "@ac2/shared";
import type { AppContext } from "../context.js";

/**
 * WebSocket `/ws` (SPEC §9.2). Clients subscribe per project; events with
 * `projectId: null` are global and go to every client.
 */
export const wsRoutes =
  (ctx: AppContext): FastifyPluginAsync =>
  async (app) => {
    app.get("/ws", { websocket: true }, (socket, req) => {
      const subscriptions = new Set<string>();

      const send = (event: ServerEvent) => {
        if (socket.readyState !== socket.OPEN) return;
        if (event.projectId !== null && !subscriptions.has(event.projectId)) return;
        socket.send(JSON.stringify(event));
      };
      const unsubscribe = ctx.events.subscribe(send);

      socket.on("message", (raw: Buffer) => {
        let msg: ClientMessage;
        try {
          msg = ClientMessage.parse(JSON.parse(raw.toString()));
        } catch {
          socket.send(JSON.stringify({ type: "error", projectId: null, ts: new Date().toISOString(), payload: { message: "invalid client message" } }));
          return;
        }
        switch (msg.type) {
          case "subscribe":
            subscriptions.add(msg.projectId);
            break;
          case "unsubscribe":
            subscriptions.delete(msg.projectId);
            break;
          case "ping":
            socket.send(JSON.stringify({ type: "pong" }));
            break;
        }
      });

      socket.on("close", unsubscribe);
      socket.on("error", (err: Error) => req.log.warn({ err }, "websocket error"));
    });
  };
