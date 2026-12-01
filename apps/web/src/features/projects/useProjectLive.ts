import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Approval, ChatDelta, ChatMessage, Project, ProjectLiveStatus, Run, RunEvent, type ServerEvent } from "@ac2/shared";
import { z } from "zod";
import { liveSocket } from "../../lib/ws";
import { projectKeys } from "./api";

/**
 * Applies a project's WebSocket events to the query cache, so every panel updates live.
 * Persisted data (messages, approvals, runs, project) is written into the cache directly;
 * the streaming text of the current assistant reply is returned as local state.
 * After a reconnect everything is refetched over REST (AC8).
 */
export function useProjectLive(projectId: string): { streaming: string } {
  const qc = useQueryClient();
  const [streaming, setStreaming] = useState("");

  useEffect(() => {
    const upsert = <T extends { id: string }>(key: readonly unknown[], item: T) =>
      qc.setQueryData<T[]>(key, (old) => {
        if (!old) return old;
        const i = old.findIndex((x) => x.id === item.id);
        return i === -1 ? [...old, item] : old.map((x, j) => (j === i ? item : x));
      });

    const onEvent = (e: ServerEvent) => {
      switch (e.type) {
        case "chat.delta": {
          const d = ChatDelta.safeParse(e.payload);
          if (d.success) setStreaming((s) => s + d.data.text);
          return;
        }
        case "chat.message": {
          const m = ChatMessage.safeParse(e.payload);
          if (!m.success) return;
          upsert(projectKeys.messages(projectId), m.data);
          if (m.data.role === "assistant") setStreaming("");
          return;
        }
        case "approval.requested":
        case "approval.resolved": {
          const a = Approval.safeParse(e.payload);
          if (a.success) upsert(projectKeys.approvals(projectId), a.data);
          return;
        }
        case "run.queued":
        case "run.started":
        case "run.finished": {
          const r = Run.safeParse(e.payload);
          if (!r.success) return;
          qc.setQueryData<Run[]>(projectKeys.runs(projectId), (old) => {
            if (!old) return old;
            const rest = old.filter((x) => x.id !== r.data.id);
            return [r.data, ...rest]; // newest first, like the API
          });
          void qc.invalidateQueries({ queryKey: projectKeys.all, exact: true });
          return;
        }
        case "run.event": {
          const ev = RunEvent.extend({ runId: z.string() }).safeParse(e.payload);
          if (!ev.success) return;
          const { runId, ...event } = ev.data;
          // Append only if the lane's history is loaded; otherwise it is fetched in full when opened.
          qc.setQueryData<RunEvent[]>(projectKeys.runEvents(runId), (old) =>
            old && !old.some((x) => x.seq === event.seq) ? [...old, event] : old,
          );
          return;
        }
        case "files.changed":
          void qc.invalidateQueries({ queryKey: projectKeys.content(projectId) });
          return;
        case "phase.changed": {
          const p = Project.safeParse(e.payload);
          if (p.success) qc.setQueryData(projectKeys.project(projectId), p.data);
          return;
        }
        case "orchestrator.status": {
          const s = ProjectLiveStatus.safeParse(e.payload);
          if (!s.success) return;
          qc.setQueryData(projectKeys.status(projectId), s.data);
          if (!s.data.orchestratorBusy) setStreaming("");
          return;
        }
      }
    };

    const unsubscribe = liveSocket.subscribe(projectId, onEvent);
    const offReconnect = liveSocket.onReconnect(() => {
      setStreaming("");
      void qc.invalidateQueries({ queryKey: projectKeys.project(projectId) });
    });
    return () => {
      unsubscribe();
      offReconnect();
    };
  }, [projectId, qc]);

  return { streaming };
}
