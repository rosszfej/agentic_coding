import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

/**
 * Smoke E2E for ac2 itself (SPEC §3.1): the production build on its own port and a throwaway
 * data dir. Docker-independent: no project is created. Uses the installed Chrome, so no
 * browser download is needed (`AC2_E2E_CHANNEL=chromium` to use Playwright's own).
 */
const PORT = 4399;
const dataDir = process.env.AC2_E2E_DATA_DIR ?? mkdtempSync(join(tmpdir(), "ac2-e2e-"));
process.env.AC2_E2E_DATA_DIR = dataDir; // the config is evaluated again in workers

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  workers: 1,
  timeout: 60_000,
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    channel: process.env.AC2_E2E_CHANNEL ?? "chrome",
    trace: "retain-on-failure",
  },
  outputDir: "test-results",
  webServer: {
    command: "node ../apps/server/dist/main.js",
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    env: {
      NODE_ENV: "production",
      AC2_PORT: String(PORT),
      AC2_PROXY_PORT: "4395",
      AC2_DATA_DIR: dataDir,
      AC2_LOG_LEVEL: "warn",
    },
  },
});
