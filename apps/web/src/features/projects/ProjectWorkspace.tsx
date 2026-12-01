import { useState } from "react";
import { useParams } from "react-router";
import type { SubAgentId } from "@ac2/shared";
import { StageMap } from "../../components/pixel/StageMap";
import { Status } from "../../components/ui";
import { AgentParty } from "./AgentParty";
import { useApprovals, useLiveStatus, useMessages, useProject, useRuns } from "./api";
import { CenterTabs } from "./CenterTabs";
import { ChatPanel } from "./ChatPanel";
import { StatusPanel } from "./StatusPanel";
import { useProjectLive } from "./useProjectLive";

/** Project workspace (SPEC §9.1, DESIGN §8): stage map, then chat · centre · status. */
export function ProjectWorkspace() {
  const { projectId = "" } = useParams();
  const project = useProject(projectId);
  const messages = useMessages(projectId);
  const approvals = useApprovals(projectId);
  const runs = useRuns(projectId);
  const live = useLiveStatus(projectId);
  const { streaming } = useProjectLive(projectId);
  const [agentFilter, setAgentFilter] = useState<SubAgentId | null>(null);

  if (project.isPending) return <Status tone="neutral">Loading project…</Status>;
  if (project.error) return <Status tone="error">Could not load project: {project.error.message}</Status>;
  const p = project.data;
  const runList = runs.data ?? [];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-pixel text-[16px] uppercase">{p.name}</h1>
        <StageMap phase={p.phase} lastRunAgent={runList[0]?.agent ?? null} fixRound={p.fixRoundsUsed || undefined} />
      </div>
      <div className="grid grid-cols-1 gap-7 min-[900px]:grid-cols-[1fr_2fr_1fr]">
        <ChatPanel
          projectId={p.id}
          messages={messages.data ?? []}
          runs={runList}
          approvals={approvals.data ?? []}
          streaming={streaming}
          busy={live.data?.orchestratorBusy ?? false}
        />
        <div className="flex flex-col gap-4">
          <AgentParty runs={runList} live={live.data} filter={agentFilter} onFilter={setAgentFilter} />
          <CenterTabs projectId={p.id} runs={runList} agentFilter={agentFilter} />
        </div>
        <StatusPanel project={p} live={live.data} />
      </div>
    </div>
  );
}
