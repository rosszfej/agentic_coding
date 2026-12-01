import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createHarness, type TestHarness } from "./helpers.js";

/** SPEC §12.1 "API access": what a browser on another site (or the app preview) can't do. */
describe("request guard", () => {
  let h: TestHarness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  const req = (method: "GET" | "POST" | "PUT", url: string, headers: Record<string, string>, payload?: string) =>
    h.rawInject({ method, url, headers, ...(payload !== undefined ? { payload } : {}) });

  it.each([
    ["127.0.0.1:4310", 200],
    ["localhost:4310", 200],
    ["[::1]:4310", 200],
    ["LOCALHOST:4310", 200],
    ["evil.example.com", 421], // DNS rebinding: attacker domain resolving to 127.0.0.1
    ["127.0.0.1:9999", 421],
    ["", 421],
  ])("Host %j → %i", async (host, status) => {
    expect((await req("GET", "/api/settings", host ? { host } : {})).statusCode).toBe(status);
  });

  it.each([
    ["http://127.0.0.1:4310", 200],
    ["http://localhost:4310", 200],
    ["http://127.0.0.1:5173", 200], // Vite dev server (not production)
    ["http://127.0.0.1:32775", 403], // the generated app's preview
    ["https://evil.example.com", 403],
    ["null", 403],
  ])("Origin %j → %i", async (origin, status) => {
    expect((await req("GET", "/api/settings", { host: "127.0.0.1:4310", origin })).statusCode).toBe(status);
  });

  it("blocks cross-origin WebSocket handshakes", async () => {
    const res = await req("GET", "/ws", { host: "127.0.0.1:4310", origin: "http://127.0.0.1:32775" });
    expect(res.statusCode).toBe(403);
  });

  it.each([
    ["text/plain", 415],
    ["application/x-www-form-urlencoded", 415],
    ["multipart/form-data; boundary=x", 415],
    ["application/json; charset=utf-8", 200],
  ])("mutating request with %s → %i", async (type, status) => {
    const res = await req("PUT", "/api/settings", { host: "127.0.0.1:4310", "content-type": type }, "{}");
    expect(res.statusCode).toBe(status);
  });

  it("requires a content type on body-less mutations too, and accepts an empty JSON body", async () => {
    expect((await req("POST", "/api/docker/build-image", { host: "127.0.0.1:4310" })).statusCode).toBe(415);
    expect((await req("POST", "/api/docker/build-image", { host: "127.0.0.1:4310", "content-type": "application/json" })).statusCode).toBe(202);
  });

  it("never sends CORS headers", async () => {
    const res = await req("GET", "/api/settings", { host: "127.0.0.1:4310", origin: "http://127.0.0.1:4310" });
    expect(Object.keys(res.headers).filter((k) => k.startsWith("access-control-"))).toEqual([]);
  });
});

describe("access rules", () => {
  it("production accepts only the UI origin", () => {
    const { access } = loadConfig({ NODE_ENV: "production" });
    expect(access.allowedOrigins).toEqual(["http://127.0.0.1:4310", "http://localhost:4310", "http://[::1]:4310"]);
  });

  it("a non-loopback host must be listed explicitly", () => {
    const { access } = loadConfig({ NODE_ENV: "production", AC2_HOST: "0.0.0.0", AC2_ALLOWED_HOSTS: "mybox.local:4310" });
    expect(access.allowedHosts).toEqual(["0.0.0.0:4310", "mybox.local:4310"]);
  });
});
