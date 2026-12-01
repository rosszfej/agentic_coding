import { eq } from "drizzle-orm";
import type { AgentId, AgentSettings } from "@ac2/shared";
import type { Db } from "../db/client.js";
import { agentSettings } from "../db/schema.js";
import { DEFAULT_AGENT_SETTINGS } from "./defaults.js";

/** Reads per-agent settings (SPEC §6.4). Editing arrives with the Agents page in M5. */
export class AgentSettingsService {
  constructor(private readonly db: Db) {}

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
}
