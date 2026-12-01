import { statSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type SettingsResponse } from "@ac2/shared";
import { createHarness, type TestHarness } from "./helpers.js";

const API_KEY = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz-WXYZ";

describe("settings API", () => {
  let h: TestHarness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it("returns defaults and no secrets on a fresh install", async () => {
    const res = await h.app.inject({ method: "GET", url: "/api/settings" });
    expect(res.statusCode).toBe(200);
    const body = res.json<SettingsResponse>();
    expect(body.settings).toEqual(DEFAULT_SETTINGS);
    expect(body.secrets.anthropicApiKey).toEqual({ set: false, masked: null });
    expect(body.server.hostIsLoopback).toBe(true);
  });

  it("persists partial settings updates", async () => {
    const res = await h.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { settings: { llmMode: "subscription", maxFixRounds: 7 } },
    });
    expect(res.statusCode).toBe(200);
    expect(h.ctx.settings.get()).toMatchObject({ llmMode: "subscription", maxFixRounds: 7, maxConcurrentRuns: 4 });
  });

  it("rejects invalid settings with a validation error", async () => {
    const res = await h.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { settings: { maxConcurrentRuns: 0 } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "validation_error" });
  });

  it("stores secrets 0600 and only ever returns them masked", async () => {
    const res = await h.app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { secrets: { anthropicApiKey: API_KEY } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(API_KEY);
    expect(res.json<SettingsResponse>().secrets.anthropicApiKey).toEqual({ set: true, masked: "sk-ant-…WXYZ" });

    expect(statSync(h.ctx.config.secretsPath).mode & 0o777).toBe(0o600);
    expect(h.ctx.secrets.get("anthropicApiKey")).toBe(API_KEY);

    const get = await h.app.inject({ method: "GET", url: "/api/settings" });
    expect(get.body).not.toContain(API_KEY);
  });

  it("clears a secret with null and leaves absent ones untouched", async () => {
    h.ctx.secrets.update({ anthropicApiKey: API_KEY, claudeOauthToken: "sk-ant-oat01-token-value-1234" });
    await h.app.inject({ method: "PUT", url: "/api/settings", payload: { secrets: { anthropicApiKey: null } } });
    expect(h.ctx.secrets.get("anthropicApiKey")).toBeUndefined();
    expect(h.ctx.secrets.get("claudeOauthToken")).toBe("sk-ant-oat01-token-value-1234");
  });

  it("tests the active mode by default and an explicit mode on request", async () => {
    await h.app.inject({ method: "POST", url: "/api/settings/test-connection" });
    await h.app.inject({ method: "POST", url: "/api/settings/test-connection", payload: { mode: "subscription" } });
    expect(h.tester.calls).toEqual(["api_key", "subscription"]);
  });

  it("returns JSON 404s for unknown API routes", async () => {
    const res = await h.app.inject({ method: "GET", url: "/api/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: "not_found" });
  });
});
