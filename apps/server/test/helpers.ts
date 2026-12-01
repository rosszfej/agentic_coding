import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { DockerStatusResponse, LlmMode, TestConnectionResponse } from "@ac2/shared";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import type { AppContext } from "../src/context.js";
import { openDatabase } from "../src/db/client.js";
import type { DockerService } from "../src/docker/dockerService.js";
import { EventBus } from "../src/events/eventBus.js";
import type { ConnectionTester } from "../src/llm/connectionTester.js";
import { SecretStore } from "../src/secrets/secretStore.js";
import { SettingsService } from "../src/settings/settingsService.js";

export class FakeConnectionTester implements ConnectionTester {
  calls: LlmMode[] = [];
  async test(mode: LlmMode): Promise<TestConnectionResponse> {
    this.calls.push(mode);
    return { ok: true, mode, model: "fake", durationMs: 1 };
  }
}

export class FakeDocker implements DockerService {
  async status(): Promise<DockerStatusResponse> {
    return { available: false, version: null, workspaceImage: { name: "ac2-workspace:latest", present: false } };
  }
}

export interface TestHarness {
  app: FastifyInstance;
  ctx: AppContext;
  tester: FakeConnectionTester;
  dataDir: string;
  close(): Promise<void>;
}

/** Real DB (in-memory) + real secret store (temp dir) + fake external services. */
export async function createHarness(opts: { webDist?: string } = {}): Promise<TestHarness> {
  const dataDir = mkdtempSync(join(tmpdir(), "ac2-test-"));
  const config = loadConfig({ AC2_DATA_DIR: dataDir, ...(opts.webDist ? { AC2_WEB_DIST: opts.webDist } : {}) });
  const { db, close } = openDatabase(":memory:");
  const tester = new FakeConnectionTester();
  const ctx: AppContext = {
    config,
    db,
    secrets: new SecretStore(config.secretsPath),
    settings: new SettingsService(db),
    connectionTester: tester,
    docker: new FakeDocker(),
    events: new EventBus(),
  };
  const app = await buildApp(ctx, { serveWeb: opts.webDist !== undefined });
  return {
    app,
    ctx,
    tester,
    dataDir,
    close: async () => {
      await app.close();
      close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
