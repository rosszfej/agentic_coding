import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DockerStatusResponse,
  SettingsResponse,
  TestConnectionResponse,
  type LlmMode,
  type SettingsUpdate,
} from "@ac2/shared";
import { apiRequest } from "../../lib/api";

export const settingsKeys = {
  settings: ["settings"] as const,
  docker: ["docker", "status"] as const,
};

export function useSettings() {
  return useQuery({
    queryKey: settingsKeys.settings,
    queryFn: () => apiRequest("GET", "/settings", SettingsResponse),
  });
}

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (update: SettingsUpdate) => apiRequest("PUT", "/settings", SettingsResponse, update),
    onSuccess: (data) => qc.setQueryData(settingsKeys.settings, data),
  });
}

export function useTestConnection() {
  return useMutation({
    mutationFn: (mode: LlmMode) =>
      apiRequest("POST", "/settings/test-connection", TestConnectionResponse, { mode }),
  });
}

export function useDockerStatus() {
  return useQuery({
    queryKey: settingsKeys.docker,
    queryFn: () => apiRequest("GET", "/docker/status", DockerStatusResponse),
    refetchInterval: 15_000,
  });
}
