import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { query as sdkQuery, type Options, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { FastifyBaseLogger } from "fastify";
import type { ChatMessage, ProjectLiveStatus } from "@ac2/shared";
import type { AgentSettingsService } from "../agents/agentSettingsService.js";
import type { GateManager } from "../approvals/gateManager.js";
import type { MessageService } from "../chat/messageService.js";
import type { Config } from "../config.js";
import type { EventBus } from "../events/eventBus.js";
import { buildLlmEnv, MissingCredentialError } from "../llm/credentials.js";
import type { ProjectService } from "../projects/projectService.js";
import type { RunService } from "../runs/runService.js";
import type { SecretStore } from "../secrets/secretStore.js";
import type { SettingsService } from "../settings/settingsService.js";
import type { SkillResolver } from "../skills/skillResolver.js";
import { createAc2Tools, type Ac2Tool, type Ac2ToolDeps } from "./ac2Tools.js";
import { mcpToolName, MCP_SERVER_NAME, toSdkMcpServer } from "./mcp.js";
import { buildProjectState, renderStateHeader } from "./projectState.js";

export interface OrchestratorHostDeps {
  config: Config;
  log: FastifyBaseLogger;
  projects: ProjectService;
  messages: MessageService;
  gates: GateManager;
  runs: RunService;
  skills: SkillResolver;
  agents: AgentSettingsService;
  settings: SettingsService;
  secrets: SecretStore;
  events: EventBus;
  toolDeps: Ac2ToolDeps;
  /** Injectable for tests. */
  query?: typeof sdkQuery;
  baseEnv?: NodeJS.ProcessEnv;
}

interface TurnContext {
  turnId: string;
  errorReported: boolean;
}

interface ProjectTurnState {
  busy: boolean;
  /** Prompts waiting for the next turn (user messages and ac2 notes), in order. */
  queue: string[];
  abort: AbortController | null;
  /** Tools of the running turn (they carry the turn's run budget). */
  tools: Ac2Tool[] | null;
}

/**
 * The Orchestrator (SPEC §4.1): one Agent SDK session per project, running in the server
 * process with NO built-in tools, only the ac2 MCP tools. One turn at a time per project;
 * messages arriving during a turn are queued and sent together as the next turn.
 */
export class OrchestratorHost {
  private readonly turns = new Map<string, ProjectTurnState>();
  private readonly query: typeof sdkQuery;

  constructor(private readonly d: OrchestratorHostDeps) {
    this.query = d.query ?? sdkQuery;
    // An approval resolved with nobody waiting (server restarted mid-gate) starts a new turn.
    d.gates.onOrphan = (a) =>
      this.notify(
        a.projectId,
        `The user ${a.status === "approved" ? "approved" : "requested changes at"} the "${a.gate}" gate` +
          `${a.feedback ? `: ${a.feedback}` : "."} (This approval was requested before a server restart; continue from here.)`,
      );
  }

  /** User chat message: persisted, broadcast, queued; starts a turn if none is running. */
  sendUserMessage(projectId: string, text: string): ChatMessage {
    this.d.projects.getRow(projectId);
    const msg = this.d.messages.add(projectId, "user", text);
    this.enqueue(projectId, text);
    return msg;
  }

  /** A note from ac2 itself (not the user), shown in the chat as a system message. */
  notify(projectId: string, note: string): void {
    this.d.messages.add(projectId, "system", note);
    this.enqueue(projectId, `[ac2] ${note}`);
  }

  /** Stop all (SPEC §9.1): abort the turn, stop runs, close pending approvals, drop the queue. */
  async stop(projectId: string): Promise<{ stoppedRuns: number }> {
    const t = this.state(projectId);
    t.queue = [];
    t.abort?.abort();
    this.d.gates.cancelPending(projectId, "stopped by user");
    const stoppedRuns = await this.d.runs.stopProject(projectId);
    const project = this.d.projects.setPhase(projectId, "stopped");
    this.d.events.publish("phase.changed", projectId, project);
    this.publishStatus(projectId);
    return { stoppedRuns };
  }

  liveStatus(projectId: string): ProjectLiveStatus {
    const t = this.state(projectId);
    return {
      orchestratorBusy: t.busy,
      queuedMessages: t.queue.length,
      activeRunIds: this.d.runs.list(projectId).filter((r) => this.d.runs.isActive(r.id)).map((r) => r.id),
      pendingApprovalIds: this.d.gates
        .list(projectId)
        .filter((a) => a.status === "pending")
        .map((a) => a.id),
    };
  }

  /** The tools handed to the SDK for the running turn (same instances the MCP server wraps). */
  turnTools(projectId: string): Ac2Tool[] | null {
    return this.state(projectId).tools;
  }

  /** Resolves when the project has no running turn and nothing queued (tests, shutdown). */
  async idle(projectId: string): Promise<void> {
    while (this.state(projectId).busy) await new Promise((r) => setTimeout(r, 10));
  }

  private state(projectId: string): ProjectTurnState {
    let t = this.turns.get(projectId);
    if (!t) this.turns.set(projectId, (t = { busy: false, queue: [], abort: null, tools: null }));
    return t;
  }

  private enqueue(projectId: string, prompt: string): void {
    const t = this.state(projectId);
    t.queue.push(prompt);
    this.publishStatus(projectId);
    if (!t.busy) void this.drain(projectId);
  }

  private async drain(projectId: string): Promise<void> {
    const t = this.state(projectId);
    t.busy = true;
    try {
      while (t.queue.length) {
        const prompt = t.queue.splice(0).join("\n\n");
        this.publishStatus(projectId);
        await this.runTurn(projectId, prompt);
      }
    } finally {
      t.busy = false;
      t.abort = null;
      t.tools = null;
      this.publishStatus(projectId);
    }
  }

  private async runTurn(projectId: string, prompt: string, allowResume = true): Promise<void> {
    const { d } = this;
    const project = d.projects.getRow(projectId);
    const settings = d.agents.get("orchestrator");
    const skill = d.skills.roleSkill(projectId, "orchestrator");
    const header = renderStateHeader(buildProjectState(projectId, d), project);

    let env: Record<string, string>;
    try {
      env = buildLlmEnv(d.baseEnv ?? process.env, d.settings.get().llmMode, d.secrets);
    } catch (err) {
      if (err instanceof MissingCredentialError) {
        d.messages.add(projectId, "system", `${err.message} Set it in Settings, then send a message to continue.`);
        return;
      }
      throw err;
    }
    // Keep orchestrator sessions out of the user's own ~/.claude.
    const configDir = join(d.config.dataDir, "orchestrator", "claude-config");
    const cwd = join(d.config.dataDir, "orchestrator", "sessions", projectId);
    mkdirSync(configDir, { recursive: true });
    mkdirSync(cwd, { recursive: true });

    const maxRuns = d.settings.get().maxRunsPerUserMessage;
    const tools = createAc2Tools(projectId, d.toolDeps, { remaining: maxRuns, max: maxRuns });
    this.state(projectId).tools = tools;
    const abort = new AbortController();
    this.state(projectId).abort = abort;
    const resume = allowResume ? (project.orchestratorSessionId ?? undefined) : undefined;

    const options: Options = {
      model: settings.model,
      maxTurns: settings.maxTurns,
      systemPrompt: `${skill.body}\n\n${header}`,
      tools: [], // no built-in tools at all: no Read/Write/Bash on the host
      mcpServers: { [MCP_SERVER_NAME]: toSdkMcpServer(tools) },
      allowedTools: tools.map((t) => mcpToolName(t.name)),
      permissionMode: "dontAsk", // anything not in allowedTools is denied without asking
      includePartialMessages: true,
      settingSources: [],
      cwd,
      env: { ...env, CLAUDE_CONFIG_DIR: configDir, CLAUDE_AGENT_SDK_CLIENT_APP: "ac2/0.1.0" },
      abortController: abort,
      ...(resume ? { resume } : {}),
    };

    const turn: TurnContext = { turnId: randomUUID(), errorReported: false };
    let received = false;
    try {
      for await (const msg of this.query({ prompt, options })) {
        received = true;
        this.handleMessage(projectId, turn, msg);
      }
    } catch (err) {
      if (turn.errorReported) return; // the result message already explained it
      if (abort.signal.aborted) {
        d.messages.add(projectId, "system", "Stopped.");
        return;
      }
      if (resume && !received) {
        // The stored session is gone (e.g. config dir wiped): start a fresh one.
        d.log.warn({ projectId, err }, "orchestrator resume failed, starting a new session");
        d.projects.setSession(projectId, null);
        return this.runTurn(projectId, prompt, false);
      }
      d.log.error({ projectId, err }, "orchestrator turn failed");
      d.messages.add(projectId, "system", `Orchestrator error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private handleMessage(projectId: string, turn: TurnContext, msg: SDKMessage): void {
    const { d } = this;
    switch (msg.type) {
      case "system":
        if (msg.subtype === "init" && msg.session_id !== d.projects.getRow(projectId).orchestratorSessionId) {
          d.projects.setSession(projectId, msg.session_id);
        }
        return;
      case "stream_event": {
        const e = msg.event;
        if (msg.parent_tool_use_id === null && e.type === "content_block_delta" && e.delta.type === "text_delta") {
          d.events.publish("chat.delta", projectId, { turnId: turn.turnId, text: e.delta.text });
        }
        return;
      }
      case "assistant": {
        // API errors arrive as synthetic assistant messages; the result message reports them once.
        if (msg.parent_tool_use_id !== null || msg.error) return;
        const text = msg.message.content
          .flatMap((b) => (b.type === "text" ? [b.text] : []))
          .join("\n")
          .trim();
        if (text) d.messages.add(projectId, "assistant", text);
        return;
      }
      case "result":
        if (msg.subtype !== "success" || msg.is_error) {
          const why = msg.subtype === "success" ? msg.result : msg.subtype === "error_max_turns" ? "the turn hit its step limit" : msg.subtype;
          d.messages.add(projectId, "system", `Orchestrator turn ended early: ${why}`);
          turn.errorReported = true;
        }
        return;
    }
  }

  private publishStatus(projectId: string): void {
    this.d.events.publish("orchestrator.status", projectId, this.liveStatus(projectId));
  }
}
