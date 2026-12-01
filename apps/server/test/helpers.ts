import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { PassThrough } from "node:stream";
import { promisify } from "node:util";
import type { Options, Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { FastifyInstance } from "fastify";
import { pino } from "pino";
import { CliGit } from "@ac2/runner/git";
import { executeRun } from "@ac2/runner/run";
import { RunRequest, type DockerStatusResponse, type LlmMode, type TestConnectionResponse } from "@ac2/shared";
import { AgentSettingsService } from "../src/agents/agentSettingsService.js";
import { GateManager } from "../src/approvals/gateManager.js";
import { MessageService } from "../src/chat/messageService.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import type { AppContext } from "../src/context.js";
import { openDatabase } from "../src/db/client.js";
import type { DockerService } from "../src/docker/dockerService.js";
import type { ContainerInfo, ExecHandle, ExecResult, WorkspaceRuntime, WorkspaceTarget } from "../src/docker/workspaceRuntime.js";
import { EventBus } from "../src/events/eventBus.js";
import { ProjectFiles } from "../src/files/projectFiles.js";
import { GitService } from "../src/git/gitService.js";
import { PreviewService } from "../src/preview/previewService.js";
import type { ConnectionTester } from "../src/llm/connectionTester.js";
import { OrchestratorHost } from "../src/orchestrator/orchestratorHost.js";
import { ProjectService } from "../src/projects/projectService.js";
import { RunTokenRegistry } from "../src/proxy/tokens.js";
import { RunQueue } from "../src/runs/runQueue.js";
import { RunService } from "../src/runs/runService.js";
import { SecretStore } from "../src/secrets/secretStore.js";
import { seedDatabase } from "../src/seed.js";
import { SettingsService } from "../src/settings/settingsService.js";
import { SkillResolver } from "../src/skills/skillResolver.js";
import { SkillStore } from "../src/skills/skillStore.js";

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
  execs: string[][] = [];
  removed: string[] = [];
  /** Set to make the next ensureRunning fail (e.g. Docker down). */
  failEnsure: Error | null = null;
  private readonly controllers = new Map<string, AbortController>();

  async ensureRunning(target: WorkspaceTarget): Promise<ContainerInfo> {
    if (this.failEnsure) throw this.failEnsure;
    return { containerId: `fake-${target.projectId}`, previewPort: 49152, ports: { "5173": 49152, "3000": 49153 } };
  }

  async inspect(target: WorkspaceTarget) {
    return { containerId: `fake-${target.projectId}`, previewPort: 49152, ports: { "5173": 49152, "3000": 49153 }, running: true };
  }

  /** Test-only stand-in for `docker exec`: runs the command on the host in the project folder. */
  async exec(target: WorkspaceTarget, argv: string[]): Promise<ExecResult> {
    this.execs.push(argv);
    try {
      const { stdout, stderr } = await promisify(execFile)(argv[0]!, argv.slice(1), { cwd: target.dir });
      return { exitCode: 0, stdout, stderr };
    } catch (err) {
      const e = err as { code?: number; stdout?: string; stderr?: string };
      return { exitCode: typeof e.code === "number" ? e.code : 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
    }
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

  detached: string[][] = [];
  async execDetached(_target: WorkspaceTarget, argv: string[]): Promise<void> {
    this.detached.push(argv);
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

/**
 * One scripted orchestrator turn. `callTool` runs the real ac2 tool handlers (same code the MCP
 * server wraps); the returned string is streamed as deltas and sent as the assistant message.
 */
export type OrchestratorScript = (ctx: {
  prompt: string;
  options: Options;
  callTool: (name: string, args?: Record<string, unknown>) => Promise<any>;
  signal: AbortSignal;
}) => Promise<string>;

export class FakeOrchestratorBrain {
  scripts: OrchestratorScript[] = [];
  calls: { prompt: string; options: Options }[] = [];
  /** Optional per-turn failure injection: throw before emitting anything. */
  failNextWith: Error | null = null;
  /** Quick answers given while a turn ran: prompt + system prompt they saw. */
  quickCalls: { prompt: string; systemPrompt: string; options: Options }[] = [];

  quickQuery = (({ prompt, options }: { prompt: string; options: Options }) => {
    this.quickCalls.push({ prompt, systemPrompt: String(options.systemPrompt), options });
    async function* gen(): AsyncGenerator<SDKMessage> {
      yield { type: "result", subtype: "success", is_error: false, result: `Quick answer to: ${prompt}` } as unknown as SDKMessage;
    }
    return gen() as unknown as Query;
  }) as never;

  /** Uses the host's own tools for the running turn, so limits like the run budget apply. */
  constructor(private readonly host: () => OrchestratorHost) {}

  query = (({ prompt, options }: { prompt: string; options: Options }) => {
    this.calls.push({ prompt, options });
    const projectId = /sessions\/([^/]+)$/.exec(options.cwd ?? "")![1]!;
    const fail = this.failNextWith;
    this.failNextWith = null;
    const script = fail ? undefined : this.scripts.shift();
    const tools = this.host().turnTools(projectId) ?? [];
    const signal = options.abortController!.signal;
    async function* gen(): AsyncGenerator<SDKMessage> {
      if (fail) throw fail;
      if (!script) throw new Error("no orchestrator script left");
      yield { type: "system", subtype: "init", session_id: options.resume ?? `session-${projectId}` } as unknown as SDKMessage;
      const text = await script({
        prompt,
        options,
        signal,
        callTool: async (name, args = {}) => {
          const t = tools.find((x) => x.name === name);
          if (!t) throw new Error(`unknown tool ${name}`);
          return t.handler(args as never);
        },
      });
      if (signal.aborted) throw new Error("aborted");
      for (const chunk of text.match(/.{1,8}/gs) ?? []) {
        yield { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: chunk } } } as unknown as SDKMessage;
      }
      yield { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text }] } } as unknown as SDKMessage;
      yield { type: "result", subtype: "success", is_error: false, result: text } as unknown as SDKMessage;
    }
    return gen() as unknown as Query;
  }) as never;
}

export interface TestHarness {
  app: FastifyInstance;
  /** The app's original inject, without the browser-like defaults (for guard tests). */
  rawInject: FastifyInstance["inject"];
  ctx: AppContext;
  tokens: RunTokenRegistry;
  tester: FakeConnectionTester;
  runtime: InProcessRuntime;
  brain: FakeOrchestratorBrain;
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
  const projects = new ProjectService(db, settings, config.projectsDir, runtime);
  const tokens = new RunTokenRegistry();
  const files = new ProjectFiles();
  const skillStore = new SkillStore(db, config.skillsDir);
  const agents = new AgentSettingsService(db, () => skillStore.libraryNames());
  const skills = new SkillResolver(db);
  const queue = new RunQueue(() => {
    const s = settings.get();
    return { global: s.maxConcurrentRuns, perProject: s.maxParallelAgents };
  });
  const runs = new RunService({
    db, projects, agents, skills, settings, secrets, runtime, events, log, tokens, queue, files,
    proxyBaseUrl: "http://host.docker.internal:4311",
    killGraceMs: 50,
  });
  const messages = new MessageService(db, events);
  const gates = new GateManager(db, projects, events);
  const toolDeps = { projects, runs, gates, settings, files, events };
  // eslint-disable-next-line prefer-const
  let orchestrator: OrchestratorHost;
  const brain = new FakeOrchestratorBrain(() => orchestrator);
  orchestrator = new OrchestratorHost({
    config, log, projects, messages, gates, runs, skills, agents, settings, secrets, events, toolDeps,
    query: brain.query,
    quickQuery: brain.quickQuery,
    baseEnv: {},
  });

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
  const app = await buildApp(ctx, { serveWeb: opts.webDist !== undefined });
  // Tests talk to the API like the real UI does: allowed Host, JSON for mutating requests.
  const rawInject = app.inject.bind(app) as FastifyInstance["inject"];
  app.inject = ((opts: unknown) => {
    if (typeof opts !== "object" || opts === null) return rawInject(opts as never);
    const o = { ...(opts as object) } as { method?: string; headers?: Record<string, string>; payload?: unknown };
    const headers: Record<string, string> = { host: "127.0.0.1:4310", ...(o.headers ?? {}) };
    if (o.method && o.method !== "GET" && o.payload === undefined) o.payload = {};
    if (o.method && o.method !== "GET" && !Object.keys(headers).some((k) => k.toLowerCase() === "content-type") && !Buffer.isBuffer(o.payload)) {
      headers["content-type"] = "application/json";
    }
    return rawInject({ ...o, headers } as never);
  }) as FastifyInstance["inject"];
  return {
    app,
    rawInject,
    ctx,
    tokens,
    tester,
    runtime,
    brain,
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
