import { AGENT_IDS, type AgentId, type ProjectLiveStatus, type Run, type SubAgentId } from "@ac2/shared";
import { AgentSprite, AGENT_LABEL } from "../../components/pixel/AgentSprite";
import { StatusWord } from "../../components/ui";
import { runStatusWord } from "./status";

/**
 * Agent party (DESIGN §6): five sprites with a status word; running agents framed in accent.
 * Clicking a sub-agent filters Activity to it (click again to clear).
 */
export function AgentParty({
  runs,
  live,
  filter,
  onFilter,
}: {
  runs: Run[];
  live: ProjectLiveStatus | undefined;
  filter?: SubAgentId | null;
  onFilter?: (agent: SubAgentId | null) => void;
}) {
  return (
    <ul className="grid grid-cols-2 gap-2 bg-panel-2 p-2 sm:grid-cols-5" aria-label="Agents">
      {AGENT_IDS.map((agent) => {
        const { word, tone, running, count } = agentState(agent, runs, live);
        const content = (
          <>
            <AgentSprite agent={agent} size={84} decorative animate={running} />
            <span className="px-label" style={{ color: `var(--agent-${agent})` }}>
              {AGENT_LABEL[agent]}
              {count > 1 ? ` x${count}` : ""}
            </span>
            <StatusWord word={word} tone={tone} />
          </>
        );
        const selected = filter === agent;
        return (
          <li
            key={agent}
            className={`${running ? "bg-void outline-4 -outline-offset-4 outline-accent" : ""} ${selected ? "bg-bg" : ""}`}
          >
            {agent !== "orchestrator" && onFilter ? (
              <button
                type="button"
                aria-pressed={selected}
                aria-label={`${AGENT_LABEL[agent]}: ${word}. Show only its activity`}
                onClick={() => onFilter(selected ? null : (agent as SubAgentId))}
                className="flex w-full flex-col items-center gap-2 py-2 text-center"
              >
                {content}
              </button>
            ) : (
              <div className="flex flex-col items-center gap-2 py-2 text-center">{content}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function agentState(agent: AgentId, runs: Run[], live: ProjectLiveStatus | undefined) {
  if (agent === "orchestrator") {
    if (live?.pendingApprovalIds.length) return { word: "WAITING", tone: "accent" as const, running: false, count: 0 };
    if (live?.orchestratorBusy) return { word: "RUNNING", tone: "accent" as const, running: true, count: 1 };
    return { word: "IDLE", tone: "neutral" as const, running: false, count: 0 };
  }
  const mine = runs.filter((r) => r.agent === agent);
  const active = mine.filter((r) => r.status === "running");
  if (active.length) return { word: "RUNNING", tone: "accent" as const, running: true, count: active.length };
  const last = mine[0]; // runs are newest first
  if (!last) return { word: "IDLE", tone: "neutral" as const, running: false, count: 0 };
  return { ...runStatusWord(last.status), running: false, count: 0 };
}
