import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type TestHarness } from "./helpers.js";

describe("production mode (serving the web UI)", () => {
  let h: TestHarness;
  let webDist: string;
  beforeAll(async () => {
    webDist = mkdtempSync(join(tmpdir(), "ac2-web-"));
    writeFileSync(join(webDist, "index.html"), "<!doctype html><div id=root></div>");
    h = await createHarness({ webDist });
  });
  afterAll(async () => {
    await h.close();
    rmSync(webDist, { recursive: true, force: true });
  });

  it("serves index.html for client-side routes", async () => {
    const res = await h.app.inject({ method: "GET", url: "/settings" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('<div id=root>');
  });

  it("still returns JSON 404 for unknown API routes", async () => {
    const res = await h.app.inject({ method: "GET", url: "/api/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: "not_found" });
  });

  it("serves the API alongside the UI", async () => {
    const res = await h.app.inject({ method: "GET", url: "/api/health" });
    expect(res.json()).toEqual({ ok: true, version: "0.1.0" });
  });
});
