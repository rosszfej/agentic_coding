import { mkdirSync } from "node:fs";
import { buildApp } from "./app.js";
import { isLoopbackHost, loadConfig } from "./config.js";
import type { AppContext } from "./context.js";
import { openDatabase } from "./db/client.js";
import { DockerodeService } from "./docker/dockerService.js";
import { EventBus } from "./events/eventBus.js";
import { SdkConnectionTester } from "./llm/connectionTester.js";
import { SecretStore } from "./secrets/secretStore.js";
import { seedDatabase } from "./seed.js";
import { SettingsService } from "./settings/settingsService.js";

async function main(): Promise<void> {
  const config = loadConfig();
  mkdirSync(config.projectsDir, { recursive: true });

  const { db, close } = openDatabase(config.dbPath);
  const secrets = new SecretStore(config.secretsPath);
  const ctx: AppContext = {
    config,
    db,
    secrets,
    settings: new SettingsService(db),
    connectionTester: new SdkConnectionTester(secrets),
    docker: new DockerodeService(),
    events: new EventBus(),
  };

  const app = await buildApp(ctx, {
    logger: { level: config.logLevel },
    serveWeb: process.env.NODE_ENV === "production",
  });

  seedDatabase(db, config.skillsDir, app.log);

  if (!isLoopbackHost(config.host)) {
    app.log.warn(
      { host: config.host },
      "AC2_HOST is not a loopback address: ac2 has no login, anyone who can reach this port controls it",
    );
  }

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "shutting down");
    await app.close();
    close();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ host: config.host, port: config.port });
  app.log.info({ dataDir: config.dataDir }, "ac2 server ready");
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
