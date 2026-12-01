import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/** Repo root, resolved from this file (works for both src/ and dist/). */
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const EnvSchema = z.object({
  AC2_HOST: z.string().min(1).default("127.0.0.1"),
  AC2_PORT: z.coerce.number().int().min(1).max(65_535).default(4310),
  AC2_DATA_DIR: z.string().min(1).default(resolve(homedir(), "ac2-data")),
  AC2_SKILLS_DIR: z.string().min(1).default(resolve(REPO_ROOT, "skills")),
  AC2_WEB_DIST: z.string().min(1).default(resolve(REPO_ROOT, "apps/web/dist")),
  AC2_LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  dbPath: string;
  secretsPath: string;
  projectsDir: string;
  skillsDir: string;
  webDist: string;
  logLevel: z.infer<typeof EnvSchema>["AC2_LOG_LEVEL"];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.parse(env);
  const dataDir = resolve(expandHome(parsed.AC2_DATA_DIR));
  return {
    host: parsed.AC2_HOST,
    port: parsed.AC2_PORT,
    dataDir,
    dbPath: resolve(dataDir, "ac2.sqlite"),
    secretsPath: resolve(dataDir, "secrets.json"),
    projectsDir: resolve(dataDir, "projects"),
    skillsDir: resolve(expandHome(parsed.AC2_SKILLS_DIR)),
    webDist: resolve(expandHome(parsed.AC2_WEB_DIST)),
    logLevel: parsed.AC2_LOG_LEVEL,
  };
}

export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h);
}

function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? resolve(homedir(), p.slice(2)) : p;
}
