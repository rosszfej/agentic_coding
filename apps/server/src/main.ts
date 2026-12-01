import { pino } from "pino";
import { buildApp } from "./app.js";
import { bootstrap } from "./bootstrap.js";
import { isLoopbackHost, loadConfig } from "./config.js";

const IDLE_SWEEP_MS = 60_000;

async function main(): Promise<void> {
  const config = loadConfig();
  const log = pino({ level: config.logLevel });
  const boot = bootstrap(config, log);
  const { ctx } = boot;
  await boot.startProxy();

  const app = await buildApp(ctx, { serveWeb: process.env.NODE_ENV === "production" });

  if (!isLoopbackHost(config.host)) {
    log.warn({ host: config.host }, "AC2_HOST is not a loopback address: ac2 has no login, anyone who can reach this port controls it");
  }

  // Stop workspace containers that have been idle for too long (SPEC §4.4).
  const sweep = setInterval(() => {
    ctx.runtime.stopIdle(ctx.settings.get().container.idleStopMinutes).catch((err: unknown) => log.debug({ err }, "idle sweep failed"));
  }, IDLE_SWEEP_MS);
  sweep.unref();

  const shutdown = async (signal: string) => {
    log.info({ signal }, "shutting down");
    clearInterval(sweep);
    await app.close();
    await boot.close();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ host: config.host, port: config.port });
  log.info({ dataDir: config.dataDir }, "ac2 server ready");
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
