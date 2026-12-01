import picomatch from "picomatch";
import { z } from "zod";
import { DelegateInput, GateId, Phase, type Report } from "@ac2/shared";
import type { GateManager } from "../approvals/gateManager.js";
import type { EventBus } from "../events/eventBus.js";
import { DEFAULT_MAX_BYTES, type ProjectFiles } from "../files/projectFiles.js";
import type { ProjectService } from "../projects/projectService.js";
import type { RunService } from "../runs/runService.js";
import type { SettingsService } from "../settings/settingsService.js";
import { buildProjectState } from "./projectState.js";

/** A tool as ac2 defines it: plain zod shape + handler. The SDK adapter lives in mcp.ts. */
export interface Ac2Tool<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  description: string;
  shape: S;
  handler(args: z.infer<z.ZodObject<S>>): Promise<unknown>;
}

const tool = <S extends z.ZodRawShape>(t: Ac2Tool<S>): Ac2Tool => t as unknown as Ac2Tool;

export interface Ac2ToolDeps {
  projects: ProjectService;
  runs: RunService;
  gates: GateManager;
  settings: SettingsService;
  files: ProjectFiles;
  events: EventBus;
}

/** Delegations still allowed in the current turn (SPEC §4.5 runaway cap); shared by all tools of a turn. */
export interface RunBudget {
  remaining: number;
  max: number;
}

export type DelegateResult =
  | { status: "limit_reached"; fixRounds: { used: number; max: number }; message: string }
  | { status: "limit_reached"; runsPerMessage: number; message: string }
  | { runId: string; runStatus: string; commitSha: string | null; report: Report; tellUser: string };

/** The user only sees run cards otherwise; a sentence from the orchestrator keeps them in the loop. */
const TELL_USER = "Before your next tool call, tell the user in one or two sentences what this agent did and what happens next.";

/**
 * The orchestrator's only way to affect the world (SPEC §4.2). All limits are enforced here,
 * in server code: fix rounds, parallelism, write-scope overlap, read-only file access.
 */
export function createAc2Tools(
  projectId: string,
  d: Ac2ToolDeps,
  budget: RunBudget = { remaining: Infinity, max: Infinity },
): Ac2Tool[] {
  const delegateOne = async (input: DelegateInput): Promise<DelegateResult> => {
    if (budget.remaining <= 0) {
      return {
        status: "limit_reached",
        runsPerMessage: budget.max,
        message: `This user message already used ${budget.max} delegations. Stop and report to the user what was done and what is left.`,
      };
    }
    budget.remaining--;
    if (input.kind === "fix" && !d.projects.tryConsumeFixRound(projectId)) {
      const p = d.projects.get(projectId);
      return {
        status: "limit_reached",
        fixRounds: { used: p.fixRoundsUsed, max: p.maxFixRounds },
        message: "Fix-round limit reached. Stop, set phase awaiting_user and tell the user what still fails.",
      };
    }
    const { run, report } = await d.runs.run(projectId, input);
    if (report.results) d.events.publish("test.report", projectId, { runId: run.id, results: report.results });
    return { runId: run.id, runStatus: run.status, commitSha: run.commitSha, report, tellUser: TELL_USER };
  };

  const delegateShape = DelegateInput.shape;

  return [
    tool({
      name: "delegate",
      description:
        "Run one agent on one task and wait for its report. kind=fix uses one fix round; if none are left, or this user message has used up its delegations, it returns {status:'limit_reached'} without running.",
      shape: delegateShape,
      handler: (args) => delegateOne(DelegateInput.parse(args)),
    }),

    tool({
      name: "delegate_parallel",
      description:
        "Run several agents at once and wait for all reports. Every task must declare its write scope in `files` (paths or globs); tasks whose scopes overlap, or without `files`, are rejected.",
      shape: { tasks: z.array(DelegateInput).min(1) },
      handler: async ({ tasks }) => {
        const max = d.settings.get().maxParallelAgents;
        if (tasks.length > max) return { error: `at most ${max} parallel tasks are allowed` };
        const conflict = findScopeConflict(tasks);
        if (conflict) return { error: conflict };
        return { results: await Promise.all(tasks.map((t) => delegateOne(t))) };
      },
    }),

    tool({
      name: "request_approval",
      description:
        "Ask the user to approve at a gate. Always call it at a gate: if the gate is disabled the server approves immediately ({approved:true, auto:true}). Otherwise blocks until the user approves or requests changes ({approved, feedback}).",
      shape: { gate: GateId, summary: z.string().min(1), files: z.array(z.string()).optional() },
      handler: ({ gate, summary, files }) => d.gates.request(projectId, gate, summary, files),
    }),

    tool({
      name: "set_phase",
      description: "Update the phase shown in the status panel.",
      shape: { phase: Phase, note: z.string().optional() },
      handler: async ({ phase }) => {
        const project = d.projects.setPhase(projectId, phase);
        d.events.publish("phase.changed", projectId, project);
        return { phase: project.phase };
      },
    }),

    tool({
      name: "get_project_state",
      description: "Phase, gates, fix rounds used/limit, recent runs, last test report, open bug ids, pending approvals.",
      shape: {},
      handler: async () => buildProjectState(projectId, d),
    }),

    tool({
      name: "list_files",
      description: "Read-only recursive listing of the project folder (node_modules, .git, dist and test output are skipped).",
      shape: { path: z.string().optional() },
      handler: async ({ path }) => d.files.list(d.projects.dirOf(d.projects.getRow(projectId)), path),
    }),

    tool({
      name: "read_file",
      description: `Read a file inside the project folder (read-only). Default maxBytes ${DEFAULT_MAX_BYTES}.`,
      shape: { path: z.string().min(1), maxBytes: z.number().int().positive().max(1_000_000).optional() },
      handler: async ({ path, maxBytes }) => d.files.read(d.projects.dirOf(d.projects.getRow(projectId)), path, maxBytes),
    }),
  ];
}

/**
 * Conservative overlap check between declared write scopes: two scopes overlap if one
 * matches the other or their static base directories nest. Missing scopes always conflict.
 */
export function findScopeConflict(tasks: { agent: string; files?: string[] }[]): string | null {
  if (tasks.length < 2) return null;
  const missing = tasks.find((t) => !t.files?.length);
  if (missing) return `task for ${missing.agent} has no files scope; parallel tasks must declare disjoint files`;
  for (let i = 0; i < tasks.length; i++) {
    for (let j = i + 1; j < tasks.length; j++) {
      for (const a of tasks[i]!.files!) {
        for (const b of tasks[j]!.files!) {
          if (scopesOverlap(a, b)) return `write scopes overlap: "${a}" (task ${i + 1}) and "${b}" (task ${j + 1})`;
        }
      }
    }
  }
  return null;
}

function scopesOverlap(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/^\.?\/+/, "").replace(/\/+$/, "");
  const [x, y] = [norm(a), norm(b)];
  if (x === y || picomatch(x, { dot: true })(y) || picomatch(y, { dot: true })(x)) return true;
  // Static part of each scope ("src/lib/**" → "src/lib"; a plain path may be a directory).
  const base = (p: string) => (picomatch.scan(p).isGlob ? picomatch.scan(p).base : p);
  const nests = (outer: string, inner: string) => outer === "" || inner === outer || inner.startsWith(outer + "/");
  const [bx, by] = [base(x), base(y)];
  return nests(bx, by) || nests(by, bx);
}
