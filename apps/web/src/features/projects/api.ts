import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import {
  Approval,
  ChatMessage,
  FileContent,
  FileList,
  GitCommit,
  GitCommitDetail,
  GitFileDiff,
  PreviewStatus,
  Project,
  ProjectLiveStatus,
  Run,
  RunEvent,
  Traceability,
  type ProjectCreate,
  type ProjectUpdate,
} from "@ac2/shared";
import { apiRequest } from "../../lib/api";

export const projectKeys = {
  all: ["projects"] as const,
  project: (id: string) => ["projects", id] as const,
  messages: (id: string) => ["projects", id, "messages"] as const,
  approvals: (id: string) => ["projects", id, "approvals"] as const,
  runs: (id: string) => ["projects", id, "runs"] as const,
  status: (id: string) => ["projects", id, "status"] as const,
  /** Everything derived from the project folder; invalidated on `files.changed`. */
  content: (id: string) => ["projects", id, "content"] as const,
  files: (id: string) => ["projects", id, "content", "files"] as const,
  file: (id: string, path: string) => ["projects", id, "content", "file", path] as const,
  gitLog: (id: string) => ["projects", id, "content", "git-log"] as const,
  commit: (id: string, sha: string) => ["projects", id, "content", "commit", sha] as const,
  diff: (id: string, sha: string, path: string) => ["projects", id, "content", "diff", sha, path] as const,
  traceability: (id: string) => ["projects", id, "content", "traceability"] as const,
  preview: (id: string) => ["projects", id, "preview"] as const,
  runEvents: (runId: string) => ["runs", runId, "events"] as const,
};

const q = (path: string) => encodeURIComponent(path);

export const useRunEvents = (runId: string, enabled = true) =>
  useQuery({
    queryKey: projectKeys.runEvents(runId),
    queryFn: () => apiRequest("GET", `/runs/${runId}/events`, z.array(RunEvent)),
    enabled,
  });

export const useFiles = (id: string) =>
  useQuery({ queryKey: projectKeys.files(id), queryFn: () => apiRequest("GET", `/projects/${id}/files`, FileList) });

export const useFile = (id: string, path: string | null) =>
  useQuery({
    queryKey: projectKeys.file(id, path ?? ""),
    queryFn: () => apiRequest("GET", `/projects/${id}/file?path=${q(path!)}`, FileContent),
    enabled: Boolean(path),
  });

export const useGitLog = (id: string) =>
  useQuery({ queryKey: projectKeys.gitLog(id), queryFn: () => apiRequest("GET", `/projects/${id}/git/log`, z.array(GitCommit)) });

export const useCommit = (id: string, sha: string | null) =>
  useQuery({
    queryKey: projectKeys.commit(id, sha ?? ""),
    queryFn: () => apiRequest("GET", `/projects/${id}/git/commits/${sha}`, GitCommitDetail),
    enabled: Boolean(sha),
  });

export const useDiff = (id: string, sha: string | null, path: string | null) =>
  useQuery({
    queryKey: projectKeys.diff(id, sha ?? "", path ?? ""),
    queryFn: () => apiRequest("GET", `/projects/${id}/git/diff?commit=${sha}&path=${q(path!)}`, GitFileDiff),
    enabled: Boolean(sha && path),
  });

export const useTraceability = (id: string) =>
  useQuery({ queryKey: projectKeys.traceability(id), queryFn: () => apiRequest("GET", `/projects/${id}/traceability`, Traceability) });

export const usePreview = (id: string) =>
  useQuery({
    queryKey: projectKeys.preview(id),
    queryFn: () => apiRequest("GET", `/projects/${id}/preview`, PreviewStatus),
    refetchInterval: (query) => (query.state.data?.running ? 3000 : false),
    retry: false,
  });

export function usePreviewAction(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (action: "start" | "stop") => apiRequest("POST", `/projects/${id}/preview/${action}`, PreviewStatus),
    onSuccess: (s) => qc.setQueryData(projectKeys.preview(id), s),
  });
}

export const useProjects = () =>
  useQuery({ queryKey: projectKeys.all, queryFn: () => apiRequest("GET", "/projects", z.array(Project)) });

export const useProject = (id: string) =>
  useQuery({ queryKey: projectKeys.project(id), queryFn: () => apiRequest("GET", `/projects/${id}`, Project) });

export const useMessages = (id: string) =>
  useQuery({ queryKey: projectKeys.messages(id), queryFn: () => apiRequest("GET", `/projects/${id}/messages`, z.array(ChatMessage)) });

export const useApprovals = (id: string) =>
  useQuery({ queryKey: projectKeys.approvals(id), queryFn: () => apiRequest("GET", `/projects/${id}/approvals`, z.array(Approval)) });

export const useRuns = (id: string) =>
  useQuery({ queryKey: projectKeys.runs(id), queryFn: () => apiRequest("GET", `/projects/${id}/runs`, z.array(Run)) });

export const useLiveStatus = (id: string) =>
  useQuery({ queryKey: projectKeys.status(id), queryFn: () => apiRequest("GET", `/projects/${id}/status`, ProjectLiveStatus) });

export function useCreateProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ProjectCreate) => apiRequest("POST", "/projects", Project, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: projectKeys.all }),
  });
}

export function useUpdateProject(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ProjectUpdate) => apiRequest("PATCH", `/projects/${id}`, Project, body),
    onSuccess: (p) => qc.setQueryData(projectKeys.project(id), p),
  });
}

export function useSendMessage(id: string) {
  return useMutation({
    mutationFn: (text: string) => apiRequest("POST", `/projects/${id}/messages`, ChatMessage, { text }),
  });
}

export function useResolveApproval(id: string) {
  return useMutation({
    mutationFn: (v: { approvalId: string; approved: boolean; feedback?: string }) =>
      apiRequest("POST", `/projects/${id}/approvals/${v.approvalId}`, Approval, { approved: v.approved, feedback: v.feedback }),
  });
}

export function useStopProject(id: string) {
  return useMutation({
    mutationFn: () => apiRequest("POST", `/projects/${id}/stop`, z.object({ stopped: z.number() })),
  });
}

export function useAddFixRounds(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (add: number) => apiRequest("POST", `/projects/${id}/fix-rounds`, Project, { add }),
    onSuccess: (p) => qc.setQueryData(projectKeys.project(id), p),
  });
}
