import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import {
  Approval,
  ChatMessage,
  Project,
  ProjectLiveStatus,
  Run,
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
};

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
