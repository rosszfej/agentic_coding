import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { AgentSettings, SkillDetail, SkillImportResult, SkillOverride, SkillSummary, type AgentId, type AgentSettingsUpdate } from "@ac2/shared";
import { apiRequest } from "../../lib/api";

export const skillKeys = {
  all: ["skills"] as const,
  skill: (name: string) => ["skills", name] as const,
  overrides: (projectId: string) => ["projects", projectId, "skill-overrides"] as const,
  agents: ["agents"] as const,
};

export const useSkills = () => useQuery({ queryKey: skillKeys.all, queryFn: () => apiRequest("GET", "/skills", z.array(SkillSummary)) });

export const useSkill = (name: string | null) =>
  useQuery({ queryKey: skillKeys.skill(name ?? ""), queryFn: () => apiRequest("GET", `/skills/${name}`, SkillDetail), enabled: Boolean(name) });

/** All skill mutations refresh the list and the skill. */
function useSkillMutation<V>(fn: (v: V) => Promise<SkillDetail>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (s) => {
      qc.setQueryData(skillKeys.skill(s.name), s);
      void qc.invalidateQueries({ queryKey: skillKeys.all, exact: true });
    },
  });
}

export const useSaveSkill = (name: string) => useSkillMutation((content: string) => apiRequest("PUT", `/skills/${name}`, SkillDetail, { content }));
export const useCreateSkill = () => useSkillMutation((content: string) => apiRequest("POST", "/skills", SkillDetail, { content }));
export const useRestoreSkill = (name: string) =>
  useSkillMutation((versionId: string) => apiRequest("POST", `/skills/${name}/restore`, SkillDetail, { versionId }));
export const useResetSkill = (name: string) => useSkillMutation(() => apiRequest("POST", `/skills/${name}/reset`, SkillDetail));

export function useImportSkills() {
  const qc = useQueryClient();
  return useMutation({
    // Mutating requests must be JSON (SPEC §12.1): the zip travels base64-encoded.
    mutationFn: async (file: File) =>
      apiRequest("POST", "/skills/import", SkillImportResult, { zipBase64: await toBase64(file) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: skillKeys.all }),
  });
}

export const useOverrides = (projectId: string | null) =>
  useQuery({
    queryKey: skillKeys.overrides(projectId ?? ""),
    queryFn: () => apiRequest("GET", `/projects/${projectId}/skills`, z.array(SkillOverride)),
    enabled: Boolean(projectId),
  });

export function useSetOverride(projectId: string, name: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { versionId: string } | { content: string } | { clear: true }) =>
      "clear" in v
        ? apiRequest("DELETE", `/projects/${projectId}/skills/${name}`, SkillOverride)
        : apiRequest("PUT", `/projects/${projectId}/skills/${name}`, SkillOverride, v),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: skillKeys.overrides(projectId) });
      void qc.invalidateQueries({ queryKey: skillKeys.skill(name) });
    },
  });
}

export const useAgents = () => useQuery({ queryKey: skillKeys.agents, queryFn: () => apiRequest("GET", "/agents", z.array(AgentSettings)) });

export function useUpdateAgent(agent: AgentId) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (u: AgentSettingsUpdate) => apiRequest("PUT", `/agents/${agent}`, AgentSettings, u),
    onSuccess: () => qc.invalidateQueries({ queryKey: skillKeys.agents }),
  });
}

async function toBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
