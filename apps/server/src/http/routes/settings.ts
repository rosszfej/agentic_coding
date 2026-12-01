import type { FastifyPluginAsync } from "fastify";
import {
  SettingsUpdate,
  TestConnectionRequest,
  type SettingsResponse,
  type TestConnectionResponse,
} from "@ac2/shared";
import { isLoopbackHost } from "../../config.js";
import type { AppContext } from "../../context.js";
import { parse } from "../errors.js";

export const settingsRoutes =
  (ctx: AppContext): FastifyPluginAsync =>
  async (app) => {
    const snapshot = (): SettingsResponse => ({
      settings: ctx.settings.get(),
      secrets: {
        anthropicApiKey: ctx.secrets.status("anthropicApiKey"),
        claudeOauthToken: ctx.secrets.status("claudeOauthToken"),
      },
      server: {
        dataDir: ctx.config.dataDir,
        host: ctx.config.host,
        port: ctx.config.port,
        hostIsLoopback: isLoopbackHost(ctx.config.host),
      },
    });

    app.get("/settings", async (): Promise<SettingsResponse> => snapshot());

    app.put("/settings", async (req): Promise<SettingsResponse> => {
      const body = parse(SettingsUpdate, req.body);
      if (body.settings) ctx.settings.update(body.settings);
      if (body.secrets) ctx.secrets.update(body.secrets);
      return snapshot();
    });

    app.post("/settings/test-connection", async (req): Promise<TestConnectionResponse> => {
      const body = parse(TestConnectionRequest, req.body ?? {});
      const mode = body.mode ?? ctx.settings.get().llmMode;
      return ctx.connectionTester.test(mode);
    });
  };
