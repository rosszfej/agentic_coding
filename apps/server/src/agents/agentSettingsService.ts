import { asc, eq } from "drizzle-orm";
import { AGENT_IDS, type AgentId, type AgentSettings, type AgentSettingsUpdate } from "@ac2/shared";
import type { Db } from "../db/client.js";
import { agentSettings } from "../db/schema.js";
import { HttpError } from "../http/errors.js";
import { DEFAULT_AGENT_SETTINGS } from "./defaults.js";

/** No agent gets WebFetch (SPEC §6.4). Also stripped at run time, so old rows can't grant it. */
const FORBIDDEN_TOOLS = ["WebFetch"];

/** Per-agent settings (SPEC §6.4), edited on the Agents page. */
export class AgentSettingsService {
  constructor(
    private readonly db: Db,
    /** Names of existing library skills (validation of attachments). */
    private readonly libraryNames: () => Set<string> = () => new Set(),
  ) {}

  list(): AgentSettings[] {
    const rows = new Map(this.db.select().from(agentSettings).orderBy(asc(agentSettings.agent)).all().map((r) => [r.agent, r]));
    return AGENT_IDS.map((a) => (rows.has(a) ? this.get(a) : DEFAULT_AGENT_SETTINGS[a]));
  }

  get(agent: AgentId): AgentSettings {
    const row = this.db.select().from(agentSettings).where(eq(agentSettings.agent, agent)).get();
    if (!row) return DEFAULT_AGENT_SETTINGS[agent];
    return {
      agent,
      model: row.model,
      maxTurns: row.maxTurns,
      timeoutS: row.timeoutS,
      allowedTools: row.allowedToolsJson,
      librarySkills: row.librarySkillsJson,
      writePolicy: row.writePolicyJson,
    };
  }

  update(agent: AgentId, u: AgentSettingsUpdate): AgentSettings {
    const problems: string[] = [];
    const forbidden = u.allowedTools.filter((t) => FORBIDDEN_TOOLS.includes(t));
    if (forbidden.length) problems.push(`not allowed for any agent: ${forbidden.join(", ")}`);
    if (agent === "orchestrator") {
      // The orchestrator has only the ac2 tools; built-ins are disabled in code.
      if (u.allowedTools.length) problems.push("the orchestrator cannot get built-in tools");
      if (u.librarySkills.length) problems.push("the orchestrator has no library skills");
      if (u.writePolicy) problems.push("the orchestrator has no write policy (it cannot write)");
    } else {
      if (!u.writePolicy) problems.push("sub-agents need a write policy");
      if (u.timeoutS === null) problems.push("sub-agents need a timeout");
      const known = this.libraryNames();
      const unknown = u.librarySkills.filter((s) => !known.has(s));
      if (unknown.length) problems.push(`unknown library skills: ${unknown.join(", ")}`);
    }
    if (problems.length) throw new HttpError(400, "invalid_agent_settings", "Invalid agent settings", problems);

    const values = {
      model: u.model,
      maxTurns: u.maxTurns,
      timeoutS: u.timeoutS,
      allowedToolsJson: u.allowedTools,
      librarySkillsJson: [...new Set(u.librarySkills)],
      writePolicyJson: u.writePolicy,
    };
    this.db.insert(agentSettings).values({ agent, ...values }).onConflictDoUpdate({ target: agentSettings.agent, set: values }).run();
    return this.get(agent);
  }
}
