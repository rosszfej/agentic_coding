import { mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import { connect, createServer as createTcpServer, type Server as TcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/client.js";
import { Ac2Proxy, isAllowedHost, type ProxyEvent } from "../src/proxy/ac2Proxy.js";
import { ContainerAuth, RunTokenRegistry } from "../src/proxy/tokens.js";
import { SecretStore } from "../src/secrets/secretStore.js";
import { SettingsService } from "../src/settings/settingsService.js";

const REAL_KEY = "sk-ant-api03-REAL-KEY-0000000000";
const REAL_OAUTH = "sk-ant-oat01-REAL-OAUTH-000000000";

describe("ac2 proxy", () => {
  let dir: string;
  let upstream: Server;
  let upstreamSeen: { url: string; headers: IncomingHttpHeaders; body: string }[];
  let echo: TcpServer;
  let echoPort: number;
  let proxy: Ac2Proxy;
  let port: number;
  let tokens: RunTokenRegistry;
  let auth: ContainerAuth;
  let events: ProxyEvent[];
  let dbClose: () => void;

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        upstreamSeen.push({ url: req.url ?? "", headers: req.headers, body });
        res.writeHead(200, { "content-type": "text/event-stream", connection: "keep-alive" });
        res.write("event: a\ndata: 1\n\n");
        res.end("event: b\ndata: 2\n\n");
      });
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()));
    echo = createTcpServer((s) => s.pipe(s));
    await new Promise<void>((r) => echo.listen(0, "127.0.0.1", () => r()));
    echoPort = (echo.address() as { port: number }).port;
  });
  afterAll(async () => {
    await new Promise((r) => upstream.close(r));
    await new Promise((r) => echo.close(r));
  });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ac2-proxy-"));
    upstreamSeen = [];
    events = [];
    const secrets = new SecretStore(join(dir, "secrets.json"));
    secrets.update({ anthropicApiKey: REAL_KEY, claudeOauthToken: REAL_OAUTH });
    const { db, close } = openDatabase(":memory:");
    dbClose = close;
    tokens = new RunTokenRegistry();
    auth = new ContainerAuth(join(dir, "proxy.key"));
    proxy = new Ac2Proxy({
      tokens,
      containers: auth,
      secrets,
      settings: new SettingsService(db),
      log: pino({ level: "silent" }),
      onEvent: (e) => events.push(e),
      upstream: new URL(`http://127.0.0.1:${(upstream.address() as { port: number }).port}`),
      connectUpstream: () => connect(echoPort, "127.0.0.1"), // stands in for registry.npmjs.org:443
    });
    port = await proxy.listen(0, "127.0.0.1");
  });
  afterEach(async () => {
    await proxy.close();
    dbClose();
    rmSync(dir, { recursive: true, force: true });
  });

  const post = (headers: Record<string, string>, path = "/v1/messages?beta=true") =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path, method: "POST", headers: { "content-type": "application/json", ...headers } }, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on("error", reject);
      req.end('{"model":"m"}');
    });

  it("swaps a run token for the real API key and streams the response back", async () => {
    const token = tokens.issue({ runId: "r1", projectId: "p1", mode: "api_key" });
    const res = await post({ "x-api-key": token, "anthropic-version": "2023-06-01" });
    expect(res).toEqual({ status: 200, body: "event: a\ndata: 1\n\nevent: b\ndata: 2\n\n" });
    const [seen] = upstreamSeen;
    expect(seen!.url).toBe("/v1/messages?beta=true");
    expect(seen!.headers["x-api-key"]).toBe(REAL_KEY);
    expect(seen!.headers["anthropic-version"]).toBe("2023-06-01");
    expect(seen!.body).toBe('{"model":"m"}');
    expect(JSON.stringify(seen!.headers)).not.toContain(token);
    expect(events).toEqual([{ projectId: "p1", runId: "r1", route: "llm", target: "POST /v1/messages", allowed: true }]);
  });

  it("uses the OAuth token as a bearer credential in subscription mode", async () => {
    const token = tokens.issue({ runId: "r2", projectId: "p1", mode: "subscription" });
    await post({ authorization: `Bearer ${token}` });
    expect(upstreamSeen[0]!.headers.authorization).toBe(`Bearer ${REAL_OAUTH}`);
    expect(upstreamSeen[0]!.headers["x-api-key"]).toBeUndefined();
  });

  it("rejects unknown and revoked tokens without contacting upstream", async () => {
    const token = tokens.issue({ runId: "r3", projectId: "p1", mode: "api_key" });
    tokens.revoke("r3");
    for (const headers of [{ "x-api-key": token }, { "x-api-key": REAL_KEY }, {}] as Record<string, string>[]) {
      const res = await post(headers);
      expect(res.status).toBe(401);
      expect(JSON.parse(res.body)).toMatchObject({ type: "error", error: { type: "authentication_error" } });
    }
    expect(upstreamSeen).toHaveLength(0);
  });

  const connectVia = (target: string, user?: { id: string; secret: string }) =>
    new Promise<{ status: string; echoed?: string }>((resolve, reject) => {
      const sock = connect(port, "127.0.0.1", () => {
        const authHeader = user ? `Proxy-Authorization: Basic ${Buffer.from(`${user.id}:${user.secret}`).toString("base64")}\r\n` : "";
        sock.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${authHeader}\r\n`);
      });
      let buf = "";
      sock.on("data", (c) => {
        buf += c.toString();
        const status = buf.split("\r\n")[0]!;
        if (!buf.includes("\r\n\r\n")) return;
        if (status.includes(" 200 ")) {
          if (!buf.endsWith("ping")) return void sock.write("ping");
          resolve({ status, echoed: "ping" });
          sock.destroy();
        } else {
          resolve({ status });
          sock.destroy();
        }
      });
      sock.on("error", reject);
    });

  it("tunnels CONNECT to allowlisted domains for authenticated containers", async () => {
    const res = await connectVia("registry.npmjs.org:443", { id: "p1", secret: auth.secretFor("p1") });
    expect(res).toEqual({ status: "HTTP/1.1 200 Connection Established", echoed: "ping" });
    expect(events.at(-1)).toMatchObject({ projectId: "p1", route: "connect", target: "registry.npmjs.org:443", allowed: true });
  });

  it.each([
    ["no credentials", "registry.npmjs.org:443", undefined, "407"],
    ["wrong secret", "registry.npmjs.org:443", { id: "p1", secret: "nope" }, "407"],
    ["secret of another project", "registry.npmjs.org:443", { id: "p2", secret: "x" }, "407"],
    ["domain not allowlisted", "evil.example.com:443", "ok", "403"],
    ["non-443 port", "registry.npmjs.org:22", "ok", "403"],
    ["IP literal", "169.254.169.254:443", "ok", "403"],
  ] as const)("refuses CONNECT: %s", async (_label, target, user, code) => {
    const creds = user === "ok" ? { id: "p1", secret: auth.secretFor("p1") } : user;
    const res = await connectVia(target, creds);
    expect(res.status).toContain(code);
    expect(events.at(-1)).toMatchObject({ route: "connect", allowed: false });
    if (user === "ok") expect(events.at(-1)!.projectId).toBe("p1"); // attributable → shown in the project's Activity
  });

  it("refuses plain-HTTP forward proxying", async () => {
    const res = await new Promise<number>((resolve) => {
      const req = request({ host: "127.0.0.1", port, path: "http://example.com/", method: "GET" }, (r) => {
        r.resume();
        resolve(r.statusCode ?? 0);
      });
      req.end();
    });
    expect(res).toBe(403);
  });

  it("keeps the container-auth key private and stable across restarts", () => {
    expect(statSync(join(dir, "proxy.key")).mode & 0o777).toBe(0o600);
    expect(new ContainerAuth(join(dir, "proxy.key")).secretFor("p1")).toBe(auth.secretFor("p1"));
  });
});

describe("isAllowedHost", () => {
  it.each([
    ["registry.npmjs.org", ["registry.npmjs.org"], true],
    ["REGISTRY.npmjs.org.", ["registry.npmjs.org"], true],
    ["evil-registry.npmjs.org", ["registry.npmjs.org"], false],
    ["a.cdn.example.com", ["*.example.com"], true],
    ["example.com", ["*.example.com"], false],
    ["notexample.com", ["*.example.com"], false],
    ["registry.npmjs.org.evil.com", ["registry.npmjs.org"], false],
  ])("%s with %j → %s", (host, list, allowed) => {
    expect(isAllowedHost(host, list)).toBe(allowed);
  });
});
