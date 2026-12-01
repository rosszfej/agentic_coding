import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import { connect, type Socket } from "node:net";
import type { FastifyBaseLogger } from "fastify";
import { SECRET_FOR_MODE } from "@ac2/shared";
import type { SecretStore } from "../secrets/secretStore.js";
import type { SettingsService } from "../settings/settingsService.js";
import type { ContainerAuth, RunTokenRegistry } from "./tokens.js";

export interface ProxyEvent {
  projectId: string | null;
  runId: string | null;
  route: "llm" | "connect";
  target: string;
  allowed: boolean;
  reason?: string;
}

export interface Ac2ProxyDeps {
  tokens: RunTokenRegistry;
  containers: ContainerAuth;
  secrets: SecretStore;
  settings: SettingsService;
  log: FastifyBaseLogger;
  onEvent: (e: ProxyEvent) => void;
  /** Upstream for the LLM route; overridable in tests. */
  upstream?: URL;
  /** Opens the upstream socket for an allowed CONNECT; overridable in tests. */
  connectUpstream?: (host: string, port: number) => Socket;
}

const HOP_BY_HOP = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer",
  "transfer-encoding", "upgrade", "host", "x-api-key", "authorization",
]);

/**
 * The only thing a workspace container can reach (SPEC §4.6). Two routes:
 * - LLM: Anthropic API requests carrying a per-run token; the token is swapped for the real
 *   credential of the run's mode and the request is streamed to api.anthropic.com.
 * - CONNECT: HTTPS tunnels to domains on the egress allowlist, port 443 only.
 * Everything else is refused. Every request is reported via `onEvent`.
 */
export class Ac2Proxy {
  private server: Server | null = null;
  private readonly upstream: URL;

  constructor(private readonly d: Ac2ProxyDeps) {
    this.upstream = d.upstream ?? new URL("https://api.anthropic.com");
  }

  async listen(port: number, host: string): Promise<number> {
    const server = createServer((req, res) => this.handleRequest(req, res));
    server.on("connect", (req: IncomingMessage, socket: Socket, head: Buffer) => this.handleConnect(req, socket, head));
    server.on("clientError", (_err, socket) => socket.destroy());
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => resolve());
    });
    this.server = server;
    const addr = server.address();
    return typeof addr === "object" && addr ? addr.port : port;
  }

  async close(): Promise<void> {
    const s = this.server;
    this.server = null;
    if (s) await new Promise<void>((r) => s.close(() => r()));
  }

  /* ---------- LLM route ---------- */

  private handleRequest(req: IncomingMessage, res: ServerResponse): void {
    const url = req.url ?? "/";
    if (!url.startsWith("/")) {
      // Absolute-form = plain-HTTP forward proxying, which is never allowed.
      this.d.onEvent({ projectId: null, runId: null, route: "connect", target: url.slice(0, 200), allowed: false, reason: "plain HTTP is not allowed" });
      return deny(res, 403, "ac2 proxy: plain HTTP proxying is not allowed");
    }

    const token = tokenFrom(req.headers);
    const info = token ? this.d.tokens.lookup(token) : undefined;
    const target = `${req.method} ${url.split("?")[0]}`;
    if (!info) {
      this.d.onEvent({ projectId: null, runId: null, route: "llm", target, allowed: false, reason: "unknown or expired run token" });
      return deny(res, 401, "ac2 proxy: unknown or expired run token", "authentication_error");
    }
    const credential = this.d.secrets.get(SECRET_FOR_MODE[info.mode]);
    if (!credential) return deny(res, 503, "ac2 proxy: no credential configured for the active LLM mode", "api_error");

    const headers: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && !HOP_BY_HOP.has(k)) headers[k] = v;
    if (info.mode === "api_key") headers["x-api-key"] = credential;
    else headers.authorization = `Bearer ${credential}`;
    headers.host = this.upstream.host;

    this.d.onEvent({ projectId: info.projectId, runId: info.runId, route: "llm", target, allowed: true });
    const send = this.upstream.protocol === "https:" ? httpsRequest : httpRequest;
    const upstreamReq = send(
      new URL(url, this.upstream),
      { method: req.method, headers },
      (upstreamRes) => {
        const out: Record<string, string | string[]> = {};
        for (const [k, v] of Object.entries(upstreamRes.headers)) if (v !== undefined && !HOP_BY_HOP.has(k)) out[k] = v;
        res.writeHead(upstreamRes.statusCode ?? 502, out);
        upstreamRes.pipe(res);
      },
    );
    upstreamReq.on("error", (err) => {
      this.d.log.warn({ err, runId: info.runId }, "proxy upstream error");
      if (!res.headersSent) deny(res, 502, "ac2 proxy: upstream unreachable", "api_error");
      else res.destroy();
    });
    req.pipe(upstreamReq);
  }

  /* ---------- CONNECT route ---------- */

  private handleConnect(req: IncomingMessage, client: Socket, head: Buffer): void {
    const projectId = this.d.containers.verify(req.headers["proxy-authorization"]);
    const [host = "", portText = ""] = (req.url ?? "").split(":");
    const port = Number(portText);
    const target = `${host}:${portText}`;
    const refuse = (status: string, reason: string) => {
      this.d.onEvent({ projectId, runId: null, route: "connect", target, allowed: false, reason });
      client.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    };

    if (!projectId) return refuse("407 Proxy Authentication Required", "missing or invalid container credentials");
    if (port !== 443) return refuse("403 Forbidden", "only port 443 is allowed");
    if (!isAllowedHost(host, this.d.settings.get().egressAllowlist)) return refuse("403 Forbidden", "domain not on the egress allowlist");

    this.d.onEvent({ projectId, runId: null, route: "connect", target, allowed: true });
    const upstream = (this.d.connectUpstream ?? ((h, p) => connect(p, h)))(host, port);
    upstream.once("connect", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    const close = () => {
      upstream.destroy();
      client.destroy();
    };
    upstream.on("error", () => (client.writable && !client.destroyed ? client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n") : close()));
    client.on("error", close);
  }
}

export function isAllowedHost(host: string, allowlist: string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (!/^[a-z0-9.-]+$/.test(h)) return false; // no IP literals with ports, no odd syntax
  return allowlist.some((rule) => (rule.startsWith("*.") ? h.endsWith(rule.slice(1)) && h.length > rule.length - 1 : h === rule));
}

function tokenFrom(headers: IncomingHttpHeaders): string | null {
  const apiKey = headers["x-api-key"];
  if (typeof apiKey === "string" && apiKey) return apiKey;
  const auth = headers.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) return auth.slice(7);
  return null;
}

/** Anthropic-shaped error body, so the CLI in the container reports it clearly. */
function deny(res: ServerResponse, status: number, message: string, type = "permission_error"): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ type: "error", error: { type, message } }));
}
