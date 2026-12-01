import { existsSync } from "node:fs";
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
  /** Docker socket. Unset: DOCKER_HOST if set, else OrbStack's socket if present, else /var/run/docker.sock. */
  AC2_DOCKER_SOCKET: z.string().min(1).optional(),
  /** ac2 proxy (SPEC §4.6): listen address on the host, and how containers reach it. */
  AC2_PROXY_PORT: z.coerce.number().int().min(1).max(65_535).default(4311),
  AC2_PROXY_HOST: z.string().min(1).default("127.0.0.1"),
  AC2_PROXY_CONTAINER_HOST: z.string().min(1).default("host.docker.internal"),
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
  repoRoot: string;
  /** null → let dockerode use DOCKER_HOST. */
  dockerSocket: string | null;
  proxy: { port: number; host: string; containerHost: string; keyPath: string };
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
    repoRoot: REPO_ROOT,
    dockerSocket: resolveDockerSocket(parsed.AC2_DOCKER_SOCKET, env.DOCKER_HOST),
    proxy: {
      port: parsed.AC2_PROXY_PORT,
      host: parsed.AC2_PROXY_HOST,
      containerHost: parsed.AC2_PROXY_CONTAINER_HOST,
      keyPath: resolve(dataDir, "proxy.key"),
    },
    logLevel: parsed.AC2_LOG_LEVEL,
  };
}

export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h);
}

function resolveDockerSocket(explicit: string | undefined, dockerHost: string | undefined): string | null {
  if (explicit) return resolve(expandHome(explicit));
  if (dockerHost) return null;
  const orbstack = resolve(homedir(), ".orbstack/run/docker.sock");
  return existsSync(orbstack) ? orbstack : "/var/run/docker.sock";
}

function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? resolve(homedir(), p.slice(2)) : p;
}
