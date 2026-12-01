import { useState, type KeyboardEvent } from "react";
import type { Run, SubAgentId } from "@ac2/shared";
import { ActivityTab } from "./activity/ActivityTab";
import { DocsTab } from "./docs/DocsTab";
import { FilesTab } from "./files/FilesTab";
import { PreviewTab } from "./preview/PreviewTab";
import { TestsTab } from "./tests/TestsTab";

const TABS = ["Activity", "Docs", "Files", "Tests", "Preview"] as const;
type Tab = (typeof TABS)[number];

/** Centre panel (DESIGN §8): `--void` panel with pixel tabs. Arrow keys move between tabs. */
export function CenterTabs({ projectId, runs, agentFilter }: { projectId: string; runs: Run[]; agentFilter: SubAgentId | null }) {
  const [tab, setTab] = useState<Tab>("Activity");
  const onKey = (e: KeyboardEvent) => {
    const i = TABS.indexOf(tab);
    if (e.key === "ArrowRight") setTab(TABS[(i + 1) % TABS.length]!);
    if (e.key === "ArrowLeft") setTab(TABS[(i + TABS.length - 1) % TABS.length]!);
  };
  return (
    <section className="px-panel flex flex-1 flex-col !bg-void" aria-label="Project details">
      <div role="tablist" aria-label="Project views" className="flex flex-wrap bg-text" onKeyDown={onKey}>
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            id={`tab-${t}`}
            aria-selected={tab === t}
            aria-controls={`panel-${t}`}
            tabIndex={tab === t ? 0 : -1}
            onClick={() => setTab(t)}
            className={`min-h-11 px-4 font-pixel text-[10px] uppercase ${tab === t ? "bg-void text-accent" : "text-bg hover:bg-accent"}`}
          >
            {t}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="flex-1 p-4">
        {tab === "Activity" && <ActivityTab runs={runs} agentFilter={agentFilter} />}
        {tab === "Docs" && <DocsTab projectId={projectId} />}
        {tab === "Files" && <FilesTab projectId={projectId} />}
        {tab === "Tests" && <TestsTab runs={runs} />}
        {tab === "Preview" && <PreviewTab projectId={projectId} />}
      </div>
    </section>
  );
}
