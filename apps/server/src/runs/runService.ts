import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import {
  LIBRARY_SKILLS_DIR,
  RunnerLine,
  RunResult,
  TestResults,
  type DelegateInput,
  type Report,
  type Run,
  type RunEvent,
  type RunRequestInput,
  type RunStatus,
} from "@ac2/shared";
import type { AgentSettingsService } from "../agents/agentSettingsService.js";
import type { Db } from "../db/client.js";
import { runEvents, runs } from "../db/schema.js";
import type { WorkspaceRuntime, WorkspaceTarget } from "../docker/workspaceRuntime.js";
import type { EventBus } from "../events/eventBus.js";
import type { ProjectFiles } from "../files/projectFiles.js";
import { HttpError } from "../http/errors.js";
import { CREDENTIAL_ENV, credentialFor } from "../llm/credentials.js";
import type { RunTokenRegistry } from "../proxy/tokens.js";
import { QueueCancelledError, type RunQueue } from "./runQueue.js";
import type { ProjectService } from "../projects/projectService.js";
import type { SecretStore } from "../secrets/secretStore.js";
import type { SettingsService } from "../settings/settingsService.js";
import type { SkillResolver } from "../skills/skillResolver.js";
import { versionNumberOf } from "../skills/skillStore.js";

export type RunRow = typeof runs.$inferSelect;
export interface RunOutcome {
  run: Run;
  report: Report;
}

type StopReason = "stopped" | "timeout";
interface ActiveRun {
  projectId: string;
  target: WorkspaceTarget;
  stopReason: StopReason | null;
  /** Next run_events sequence number (runner lines and proxy events share it). */
  seq: number;
  /** false while waiting in the queue. */
  started: boolean;
  /** Aborts the wait for a queue slot (Stop on a queued run). */
  cancelQueue: AbortController;
}

/** No agent gets WebFetch (SPEC §6.4): it needs open egress and is the main injection vector. */
const FORBIDDEN_TOOLS = new Set(["WebFetch"]);

/** Keeps the CLI in the container from calling anything but the LLM route. */
const QUIET_CLI_ENV = {
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
};

export interface RunServiceDeps {
  db: Db;
  projects: ProjectService;
  agents: AgentSettingsService;
  skills: SkillResolver;
  settings: SettingsService;
  secrets: SecretStore;
  runtime: WorkspaceRuntime;
  events: EventBus;
  log: FastifyBaseLogger;
  /** Per-run LLM tokens validated by the ac2 proxy. */
  tokens: RunTokenRegistry;
  /** ANTHROPIC_BASE_URL as seen from inside a container, e.g. http://host.docker.internal:4311. */
  proxyBaseUrl: string;
  /** Concurrency gate (SPEC §4.5). */
  queue: RunQueue;
  /** Read-only project file access (to complete a tester report from its JSON file). */
  files: ProjectFiles;
  /** Grace period between TERM and KILL when stopping a run. */
  killGraceMs?: number;
}

const STDERR_TAIL = 4096;

/**
 * Executes sub-agent runs (SPEC §4.3): resolves skills + settings into a RunRequest,
 * execs ac2-runner in the project's container, persists and broadcasts every NDJSON
 * line, enforces the timeout, and records the final report.
 * Queueing / global concurrency limits arrive in M6; here every run starts immediately.
 */
export class RunService {
  private readonly active = new Map<string, ActiveRun>();

  constructor(private readonly d: RunServiceDeps) {}

  /** Runs one delegation to completion. Never rejects for run-level failures: they become a failed report. */
  async run(projectId: string, input: DelegateInput): Promise<RunOutcome> {
    const { db, events } = this.d;
    const project = this.d.projects.getRow(projectId);
    const agent = this.d.agents.get(input.agent);
    if (!agent.writePolicy) throw new Error(`agent ${input.agent} has no write policy`);
    const role = this.d.skills.roleSkill(projectId, input.agent);

    const runId = randomUUID();
    db.insert(runs)
      .values({
        id: runId,
        projectId,
        agent: input.agent,
        kind: input.kind,
        task: input.task,
        status: "queued",
        model: agent.model,
        skillVersionId: role.versionId,
        queuedAt: new Date().toISOString(),
      })
      .run();
    this.d.projects.touch(projectId);
    events.publish("run.queued", projectId, this.get(runId));

    const target: WorkspaceTarget = { projectId, dir: this.d.projects.dirOf(project) };
    const active: ActiveRun = { projectId, target, stopReason: null, seq: 0, started: false, cancelQueue: new AbortController() };
    this.active.set(runId, active);

    let result: RunResult | null = null;
    let failure: string | null = null;
    let timer: NodeJS.Timeout | undefined;
    let release: (() => void) | null = null;
    try {
      // SPEC §4.5: global and per-project caps; excess runs wait here (FIFO), shown as QUEUED.
      release = await this.d.queue.acquire(projectId, active.cancelQueue.signal);
      active.started = true;
      db.update(runs).set({ status: "running", startedAt: new Date().toISOString() }).where(eq(runs.id, runId)).run();
      events.publish("run.started", projectId, this.get(runId));

      // Fail fast if the mode has no credential; the credential itself stays on the host:
      // the container gets a per-run token that only the ac2 proxy accepts (SPEC §4.6).
      const mode = this.d.settings.get().llmMode;
      credentialFor(mode, this.d.secrets);
      this.prepareClaudeDir(projectId, target.dir, agent.librarySkills);

      const container = await this.d.runtime.ensureRunning(target);
      this.d.projects.setContainer(projectId, container.containerId, container.previewPort);

      const request: RunRequestInput = {
        runId,
        agent: input.agent,
        kind: input.kind,
        task: input.task,
        files: input.files,
        roleSkill: { name: role.name, versionId: role.versionId, body: role.body },
        librarySkills: agent.librarySkills,
        model: agent.model,
        maxTurns: agent.maxTurns,
        allowedTools: agent.allowedTools.filter((t) => !FORBIDDEN_TOOLS.has(t)),
        writePolicy: agent.writePolicy,
      };
      const token = this.d.tokens.issue({ runId, projectId, mode });
      const handle = await this.d.runtime.execRunner(target, runId, JSON.stringify(request), {
        ...QUIET_CLI_ENV,
        ANTHROPIC_BASE_URL: this.d.proxyBaseUrl,
        [CREDENTIAL_ENV[mode]]: token,
      });
      if (agent.timeoutS) timer = setTimeout(() => void this.stop(runId, "timeout"), agent.timeoutS * 1000);

      let stderr = "";
      handle.stderr.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-STDERR_TAIL);
      });
      for await (const line of createInterface({ input: handle.stdout, crlfDelay: Infinity })) {
        const parsed = parseLine(line);
        if (!parsed) {
          this.d.log.warn({ runId, line: line.slice(0, 200) }, "non-NDJSON runner output");
          continue;
        }
        this.recordEvent(projectId, runId, active, parsed.type, parsed.payload, parsed.ts);
        if (parsed.type === "result") {
          const r = RunResult.safeParse(parsed.payload);
          if (r.success) result = r.data;
        }
      }
      const exitCode = await handle.done;
      if (!result) failure = `runner exited (code ${exitCode ?? "?"}) without a result${stderr ? `: ${stderr.trim().slice(-500)}` : ""}`;
    } catch (err) {
      if (!(err instanceof QueueCancelledError)) {
        failure = err instanceof Error ? err.message : String(err);
        this.d.log.error({ runId, err }, "run failed");
      }
    } finally {
      clearTimeout(timer);
      release?.();
      this.d.tokens.revoke(runId);
      this.active.delete(runId);
    }

    let status: RunStatus;
    let report: Report;
    if (active.stopReason) {
      status = active.stopReason === "stopped" ? "stopped" : "failed";
      report = { status: "failed", summary: active.stopReason, artifacts: result?.report.artifacts ?? [] };
    } else if (result) {
      status = result.report.status;
      report = await this.withTestList(target.dir, result.report);
    } else {
      status = "failed";
      report = { status: "failed", summary: failure ?? "unknown failure", artifacts: [] };
    }
    const commitSha = result?.commitSha ?? null;

    db.update(runs)
      .set({ status, reportJson: report, commitSha, finishedAt: new Date().toISOString() })
      .where(eq(runs.id, runId))
      .run();
    const run = this.get(runId);
    events.publish("run.finished", projectId, run);
    if (commitSha) events.publish("files.changed", projectId, { runId, commitSha });
    return { run, report };
  }

  /**
   * The tester writes the per-test list into docs/reports/test-run-<n>.json and may leave it out
   * of its ac2-report (a list of hundreds of entries makes the report fragile). Take it from the
   * file then, if the counts agree.
   */
  private async withTestList(dir: string, report: Report): Promise<Report> {
    const results = report.results;
    if (!results || results.tests?.length) return report; // [] counts as missing too
    const path = report.artifacts.filter((a) => /^docs\/reports\/test-run-\d+\.json$/.test(a)).at(-1);
    if (!path) return report;
    try {
      const file = TestResults.safeParse(JSON.parse((await this.d.files.read(dir, path, 4 * 1024 * 1024)).content));
      if (!file.success || !file.data.tests) return report;
      const counted = (s: string) => file.data.tests!.filter((t) => t.status === s).length;
      if (counted("passed") !== results.passed || counted("failed") !== results.failed || counted("skipped") !== results.skipped) return report;
      return { ...report, results: { ...results, tests: file.data.tests } };
    } catch {
      return report;
    }
  }

  /** User Stop or timeout: TERM the runner, KILL after a grace period. */
  async stop(runId: string, reason: StopReason = "stopped"): Promise<void> {
    const active = this.active.get(runId);
    if (!active || active.stopReason) return;
    active.stopReason = reason;
    this.d.log.info({ runId, reason }, "stopping run");
    if (!active.started) {
      active.cancelQueue.abort(); // never started: nothing runs in the container
      return;
    }
    await this.d.runtime.signalRun(active.target, runId, "TERM").catch(() => undefined);
    setTimeout(() => {
      if (this.active.has(runId)) void this.d.runtime.signalRun(active.target, runId, "KILL").catch(() => undefined);
    }, this.d.killGraceMs ?? 15_000).unref();
  }

  async stopProject(projectId: string): Promise<number> {
    const ids = [...this.active].filter(([, a]) => a.projectId === projectId).map(([id]) => id);
    await Promise.all(ids.map((id) => this.stop(id)));
    return ids.length;
  }

  isActive(runId: string): boolean {
    return this.active.has(runId);
  }

  get(runId: string): Run {
    const row = this.d.db.select().from(runs).where(eq(runs.id, runId)).get();
    if (!row) throw new HttpError(404, "run_not_found", `Run ${runId} not found`);
    return this.toDto(row);
  }

  list(projectId: string): Run[] {
    return this.d.db
      .select()
      .from(runs)
      .where(eq(runs.projectId, projectId))
      .orderBy(sql`coalesce(${runs.queuedAt}, ${runs.startedAt}) desc`, sql`rowid desc`)
      .all()
      .map((r) => this.toDto(r));
  }

  private toDto(row: RunRow): Run {
    return { ...toDto(row), skillVersion: row.skillVersionId ? versionNumberOf(this.d.db, row.skillVersionId) : null };
  }

  events(runId: string, afterSeq = -1): RunEvent[] {
    this.get(runId);
    return this.d.db
      .select()
      .from(runEvents)
      .where(and(eq(runEvents.runId, runId), gt(runEvents.seq, afterSeq)))
      .orderBy(asc(runEvents.seq))
      .all()
      .map((e) => ({ seq: e.seq, type: e.type, payload: e.payloadJson, ts: e.ts }));
  }

  /** SPEC §12: runs that were in flight when the server died become `failed (server restart)`. */
  recoverAfterRestart(): number {
    const res = this.d.db
      .update(runs)
      .set({
        status: "failed",
        reportJson: { status: "failed", summary: "server restart", artifacts: [] },
        finishedAt: new Date().toISOString(),
      })
      .where(inArray(runs.status, ["running", "queued"]))
      .run();
    return res.changes;
  }

  /**
   * SPEC §4.3 step 2: delete and recreate /workspace/.claude/, then materialise the library
   * skills. Nothing an earlier run left there (settings, hooks, skills) survives; rmSync
   * removes a symlink itself, never its target.
   */
  private prepareClaudeDir(projectId: string, dir: string, names: string[]): void {
    rmSync(join(dir, ".claude"), { recursive: true, force: true });
    const root = join(dir, LIBRARY_SKILLS_DIR);
    mkdirSync(root, { recursive: true });
    for (const name of names) {
      const skill = this.d.skills.librarySkill(projectId, name);
      mkdirSync(join(root, name), { recursive: true });
      writeFileSync(join(root, name, "SKILL.md"), skill.content);
    }
  }

  /** Adds a server-side event (e.g. from the proxy) to an active run's stream. */
  appendEvent(runId: string, type: string, payload: unknown): boolean {
    const active = this.active.get(runId);
    if (!active) return false;
    this.recordEvent(active.projectId, runId, active, type, payload, new Date().toISOString());
    return true;
  }

  /** Active run ids of a project (for proxy events that only know the project). */
  activeRunIds(projectId: string): string[] {
    return [...this.active].filter(([, a]) => a.projectId === projectId).map(([id]) => id);
  }

  private recordEvent(projectId: string, runId: string, active: ActiveRun, type: string, payload: unknown, ts: string): void {
    const seq = active.seq++;
    this.d.db.insert(runEvents).values({ runId, seq, type, payloadJson: payload, ts }).run();
    this.d.events.publish("run.event", projectId, { runId, seq, type, payload, ts });
  }
}

function parseLine(line: string): RunnerLine | null {
  if (!line.trim()) return null;
  try {
    const parsed = RunnerLine.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function toDto(row: RunRow): Omit<Run, "skillVersion"> {
  return {
    id: row.id,
    projectId: row.projectId,
    agent: row.agent,
    kind: row.kind,
    task: row.task,
    status: row.status,
    model: row.model,
    skillVersionId: row.skillVersionId,
    report: row.reportJson ?? null,
    commitSha: row.commitSha,
    queuedAt: row.queuedAt ?? row.startedAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  };
}
