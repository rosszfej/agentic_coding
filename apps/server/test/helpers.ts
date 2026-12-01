import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { FastifyInstance } from "fastify";
import { pino } from "pino";
import { CliGit } from "@ac2/runner/git";
import { executeRun } from "@ac2/runner/run";
import { RunRequest, type DockerStatusResponse, type LlmMode, type TestConnectionResponse } from "@ac2/shared";
import { AgentSettingsService } from "../src/agents/agentSettingsService.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import type { AppContext } from "../src/context.js";
import { openDatabase } from "../src/db/client.js";
import type { DockerService } from "../src/docker/dockerService.js";
import type { ContainerInfo, ExecHandle, WorkspaceRuntime, WorkspaceTarget } from "../src/docker/workspaceRuntime.js";
import { EventBus } from "../src/events/eventBus.js";
import type { ConnectionTester } from "../src/llm/connectionTester.js";
import { ProjectService } from "../src/projects/projectService.js";
import { RunService } from "../src/runs/runService.js";
import { SecretStore } from "../src/secrets/secretStore.js";
import { seedDatabase } from "../src/seed.js";
import { SettingsService } from "../src/settings/settingsService.js";
import { SkillResolver } from "../src/skills/skillResolver.js";

export class FakeConnectionTester implements ConnectionTester {
  calls: LlmMode[] = [];
  async test(mode: LlmMode): Promise<TestConnectionResponse> {
    this.calls.push(mode);
    return { ok: true, mode, model: "fake", durationMs: 1 };
  }
}

export class FakeDocker implements DockerService {
  builds = 0;
  async status(): Promise<DockerStatusResponse> {
    return {
      available: false,
      version: null,
      workspaceImage: { name: "ac2-workspace:latest", present: false },
      build: { state: "idle", startedAt: null, finishedAt: null, error: null, logTail: [] },
    };
  }
  buildImage(): boolean {
    return ++this.builds === 1;
  }
}

/**
 * What the fake agent does inside a run: receives the workspace dir and a `tool()` that goes
 * through the runner's real PreToolUse guard; returns the final assistant text.
 */
export type AgentScript = (ctx: {
  cwd: string;
  request: RunRequest;
  signal: AbortSignal;
  tool: (name: string, input: Record<string, unknown>) => Promise<boolean>;
}) => Promise<string>;

/**
 * WorkspaceRuntime without Docker: "execs" the REAL runner logic (executeRun) in-process on the
 * project folder, with a scripted fake Agent SDK. Exercises the full server ↔ runner contract:
 * RunRequest JSON, NDJSON stream, write policy, report extraction, git commits.
 */
export class InProcessRuntime implements WorkspaceRuntime {
  scripts: AgentScript[] = [];
  execEnvs: Record<string, string>[] = [];
  removed: string[] = [];
  private readonly controllers = new Map<string, AbortController>();

  async ensureRunning(target: WorkspaceTarget): Promise<ContainerInfo> {
    return { containerId: `fake-${target.projectId}`, previewPort: 49152 };
  }

  async execRunner(target: WorkspaceTarget, runId: string, stdin: string, env: Record<string, string>): Promise<ExecHandle> {
    this.execEnvs.push(env);
    const request = RunRequest.parse({ ...JSON.parse(stdin), cwd: target.dir });
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const controller = new AbortController();
    this.controllers.set(runId, controller);
    const scripts = this.scripts;

    const query = (({ options }: { options: { cwd?: string; hooks?: { PreToolUse?: { hooks: Function[] }[] } } }) => {
      const script = scripts.shift();
      const guard = options.hooks?.PreToolUse?.[0]?.hooks[0];
      async function* gen(): AsyncGenerator<SDKMessage> {
        if (!script) throw new Error("no agent script left");
        yield { type: "system", subtype: "init", session_id: "sess" } as unknown as SDKMessage;
        const text = await script({
          cwd: target.dir,
          request,
          signal: controller.signal,
          tool: async (tool_name, tool_input) => {
            const out = await guard!({ hook_event_name: "PreToolUse", tool_name, tool_input }, "tu", { signal: controller.signal });
            return out?.hookSpecificOutput?.permissionDecision !== "deny";
          },
        });
        if (controller.signal.aborted) throw new Error("aborted");
        yield { type: "result", subtype: "success", is_error: false, result: text, session_id: "sess" } as unknown as SDKMessage;
      }
      return gen() as unknown as Query;
    }) as never;

    const done = executeRun(request, {
      query,
      git: new CliGit(target.dir),
      emit: (type, payload) => stdout.write(JSON.stringify({ type, runId, ts: new Date().toISOString(), payload }) + "\n"),
      signal: controller.signal,
      env: {},
    }).then(
      () => (stdout.end(), stderr.end(), 0),
      (err: unknown) => (stderr.end(String(err)), stdout.end(), 1),
    );
    return { stdout, stderr, done };
  }

  async signalRun(_target: WorkspaceTarget, runId: string): Promise<void> {
    this.controllers.get(runId)?.abort();
  }

  async remove(projectId: string): Promise<void> {
    this.removed.push(projectId);
  }

  async stopIdle(): Promise<string[]> {
    return [];
  }
}

export interface TestHarness {
  app: FastifyInstance;
  ctx: AppContext;
  tester: FakeConnectionTester;
  runtime: InProcessRuntime;
  dataDir: string;
  close(): Promise<void>;
}

/** Real DB (in-memory, seeded) + real files (temp dir) + fake Docker/SDK. */
export async function createHarness(opts: { webDist?: string } = {}): Promise<TestHarness> {
  const dataDir = mkdtempSync(join(tmpdir(), "ac2-test-"));
  const config = loadConfig({ AC2_DATA_DIR: dataDir, ...(opts.webDist ? { AC2_WEB_DIST: opts.webDist } : {}) });
  const log = pino({ level: "silent" });
  const { db, close } = openDatabase(":memory:");
  seedDatabase(db, config.skillsDir);

  const tester = new FakeConnectionTester();
  const runtime = new InProcessRuntime();
  const secrets = new SecretStore(config.secretsPath);
  const settings = new SettingsService(db);
  const events = new EventBus();
  const projects = new ProjectService(db, settings, config.projectsDir);
  const agents = new AgentSettingsService(db);
  const skills = new SkillResolver(db);
  const runs = new RunService({ db, projects, agents, skills, settings, secrets, runtime, events, log, killGraceMs: 50 });

  const ctx: AppContext = {
    config,
    log,
    db,
    secrets,
    settings,
    connectionTester: tester,
    docker: new FakeDocker(),
    runtime,
    agents,
    skills,
    projects,
    runs,
    events,
  };
  const app = await buildApp(ctx, { serveWeb: opts.webDist !== undefined });
  return {
    app,
    ctx,
    tester,
    runtime,
    dataDir,
    close: async () => {
      await app.close();
      close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export const reportText = (summary = "Did the work.", status = "done") =>
  "Finished.\n```ac2-report\n" + JSON.stringify({ status, summary, artifacts: [] }) + "\n```";
