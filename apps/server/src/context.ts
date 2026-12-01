import type { FastifyBaseLogger } from "fastify";
import type { AgentSettingsService } from "./agents/agentSettingsService.js";
import type { GateManager } from "./approvals/gateManager.js";
import type { MessageService } from "./chat/messageService.js";
import type { Config } from "./config.js";
import type { Db } from "./db/client.js";
import type { DockerService } from "./docker/dockerService.js";
import type { WorkspaceRuntime } from "./docker/workspaceRuntime.js";
import type { EventBus } from "./events/eventBus.js";
import type { ProjectFiles } from "./files/projectFiles.js";
import type { GitService } from "./git/gitService.js";
import type { PreviewService } from "./preview/previewService.js";
import type { ConnectionTester } from "./llm/connectionTester.js";
import type { OrchestratorHost } from "./orchestrator/orchestratorHost.js";
import type { ProjectService } from "./projects/projectService.js";
import type { RunService } from "./runs/runService.js";
import type { SecretStore } from "./secrets/secretStore.js";
import type { SettingsService } from "./settings/settingsService.js";
import type { SkillResolver } from "./skills/skillResolver.js";
import type { SkillStore } from "./skills/skillStore.js";

/**
 * Explicit dependency container passed to route plugins.
 * Built in bootstrap.ts (server + CLI); tests build their own with fakes (no module-level singletons).
 * M6 adds the run queue.
 */
export interface AppContext {
  config: Config;
  log: FastifyBaseLogger;
  db: Db;
  secrets: SecretStore;
  settings: SettingsService;
  connectionTester: ConnectionTester;
  docker: DockerService;
  runtime: WorkspaceRuntime;
  agents: AgentSettingsService;
  skills: SkillResolver;
  skillStore: SkillStore;
  projects: ProjectService;
  runs: RunService;
  messages: MessageService;
  gates: GateManager;
  files: ProjectFiles;
  git: GitService;
  preview: PreviewService;
  orchestrator: OrchestratorHost;
  events: EventBus;
}
