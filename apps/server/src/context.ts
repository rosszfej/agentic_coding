import type { Config } from "./config.js";
import type { Db } from "./db/client.js";
import type { DockerService } from "./docker/dockerService.js";
import type { EventBus } from "./events/eventBus.js";
import type { ConnectionTester } from "./llm/connectionTester.js";
import type { SecretStore } from "./secrets/secretStore.js";
import type { SettingsService } from "./settings/settingsService.js";

/**
 * Explicit dependency container passed to route plugins.
 * Built once in main.ts; tests build their own with fakes (no module-level singletons).
 * Later milestones add: projectService, runManager, orchestratorHost, gateManager, skillStore.
 */
export interface AppContext {
  config: Config;
  db: Db;
  secrets: SecretStore;
  settings: SettingsService;
  connectionTester: ConnectionTester;
  docker: DockerService;
  events: EventBus;
}
