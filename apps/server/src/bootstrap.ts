import { mkdirSync } from "node:fs";
import { pino } from "pino";
import type { FastifyBaseLogger } from "fastify";
import { AgentSettingsService } from "./agents/agentSettingsService.js";
import { GateManager } from "./approvals/gateManager.js";
import { MessageService } from "./chat/messageService.js";
import type { Config } from "./config.js";
import type { AppContext } from "./context.js";
import { openDatabase } from "./db/client.js";
import { createDockerClient } from "./docker/client.js";
import { DockerodeService } from "./docker/dockerService.js";
import { WorkspaceImageBuilder } from "./docker/imageBuilder.js";
import { DockerWorkspaceRuntime } from "./docker/workspaceRuntime.js";
import { EventBus } from "./events/eventBus.js";
import { ProjectFiles } from "./files/projectFiles.js";
import { GitService } from "./git/gitService.js";
import { PreviewService } from "./preview/previewService.js";
import { SdkConnectionTester } from "./llm/connectionTester.js";
import { OrchestratorHost } from "./orchestrator/orchestratorHost.js";
import { Ac2Proxy, type ProxyEvent } from "./proxy/ac2Proxy.js";
import { ContainerAuth, RunTokenRegistry } from "./proxy/tokens.js";
import { ProjectService } from "./projects/projectService.js";
import { RunQueue } from "./runs/runQueue.js";
import { RunService } from "./runs/runService.js";
import { SecretStore } from "./secrets/secretStore.js";
import { seedDatabase } from "./seed.js";
import { SettingsService } from "./settings/settingsService.js";
import { SkillResolver } from "./skills/skillResolver.js";
import { SkillStore } from "./skills/skillStore.js";

export interface Bootstrapped {
  ctx: AppContext;
  builder: WorkspaceImageBuilder;
  /** Starts the ac2 proxy (SPEC §4.6). Without it containers have no network at all. */
  startProxy(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Composition root shared by the server (main.ts) and the CLI: opens the DB, seeds it,
 * recovers runs interrupted by a restart, and wires every service.
 */
export function bootstrap(config: Config, log: FastifyBaseLogger = pino({ level: config.logLevel })): Bootstrapped {
  mkdirSync(config.projectsDir, { recursive: true });
  const { db, close } = openDatabase(config.dbPath);
  seedDatabase(db, config.skillsDir, log);

  const secrets = new SecretStore(config.secretsPath);
  const settings = new SettingsService(db);
  const docker = createDockerClient(config);
  const builder = new WorkspaceImageBuilder(docker, config.repoRoot, log);
  const tokens = new RunTokenRegistry();
  const files = new ProjectFiles();
  const containerAuth = new ContainerAuth(config.proxy.keyPath);
  const runtime = new DockerWorkspaceRuntime(
    docker,
    () => settings.get().container,
    { containerHost: config.proxy.containerHost, port: config.proxy.port, secretFor: (id) => containerAuth.secretFor(id) },
    log,
  );
  const events = new EventBus();
  const projects = new ProjectService(db, settings, config.projectsDir, runtime);
  const skillStore = new SkillStore(db, config.skillsDir);
  const agents = new AgentSettingsService(db, () => skillStore.libraryNames());
  const skills = new SkillResolver(db);
  const queue = new RunQueue(() => {
    const s = settings.get();
    return { global: s.maxConcurrentRuns, perProject: s.maxParallelAgents };
  });
  const runs = new RunService({
    db, projects, agents, skills, settings, secrets, runtime, events, log, tokens, queue, files,
    proxyBaseUrl: `http://${config.proxy.containerHost}:${config.proxy.port}`,
  });
  const proxy = new Ac2Proxy({
    tokens, containers: containerAuth, secrets, settings, log,
    onEvent: (e) => recordProxyEvent(e, runs, log),
  });
  const messages = new MessageService(db, events);
  const gates = new GateManager(db, projects, events);
  const orchestrator = new OrchestratorHost({
    config, log, projects, messages, gates, runs, skills, agents, settings, secrets, events,
    toolDeps: { projects, runs, gates, settings, files, events },
  });

  const recovered = runs.recoverAfterRestart();
  if (recovered) log.warn({ recovered }, "marked runs interrupted by a server restart as failed");

  const ctx: AppContext = {
    config,
    log,
    db,
    secrets,
    settings,
    connectionTester: new SdkConnectionTester(secrets),
    docker: new DockerodeService(docker, builder),
    runtime,
    agents,
    skills,
    skillStore,
    projects,
    runs,
    messages,
    gates,
    files,
    git: new GitService(runtime),
    preview: new PreviewService(runtime),
    orchestrator,
    events,
  };
  return {
    ctx,
    builder,
    startProxy: async () => {
      await proxy.listen(config.proxy.port, config.proxy.host);
      log.info({ port: config.proxy.port, host: config.proxy.host }, "ac2 proxy listening");
    },
    close: async () => {
      await proxy.close();
      close();
    },
  };
}

/** Proxy traffic → the run's event stream (denied requests show up in Activity) + the log. */
function recordProxyEvent(e: ProxyEvent, runs: RunService, log: FastifyBaseLogger): void {
  const payload = { route: e.route, target: e.target, allowed: e.allowed, ...(e.reason ? { reason: e.reason } : {}) };
  const runIds = e.runId ? [e.runId] : e.projectId ? runs.activeRunIds(e.projectId) : [];
  for (const id of runIds) runs.appendEvent(id, "proxy.request", payload);
  if (e.allowed) log.debug({ ...payload, projectId: e.projectId, runId: e.runId }, "proxy request");
  else log.warn({ ...payload, projectId: e.projectId, runId: e.runId }, "proxy request denied");
}
