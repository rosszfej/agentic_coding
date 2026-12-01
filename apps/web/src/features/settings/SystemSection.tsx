import type { SettingsResponse } from "@ac2/shared";
import { Section, Status } from "../../components/ui";
import { useDockerStatus } from "./api";

export function SystemSection({ server }: { server: SettingsResponse["server"] }) {
  const docker = useDockerStatus();
  const d = docker.data;

  return (
    <Section title="System">
      <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
        <dt className="font-medium">Data directory</dt>
        <dd>
          <code>{server.dataDir}</code>
        </dd>
        <dt className="font-medium">Listening on</dt>
        <dd>
          <code>
            {server.host}:{server.port}
          </code>
        </dd>
        <dt className="font-medium">Docker</dt>
        <dd>
          {docker.isPending ? (
            <Status tone="neutral">Checking…</Status>
          ) : d?.available ? (
            <Status tone="ok">Running (v{d.version})</Status>
          ) : (
            <Status tone="error">Not reachable{d?.error ? `: ${d.error}` : ""}</Status>
          )}
        </dd>
        <dt className="font-medium">Workspace image</dt>
        <dd>
          <code>{d?.workspaceImage.name ?? "ac2-workspace:latest"}</code>{" "}
          {d && (d.workspaceImage.present ? <Status tone="ok">present</Status> : <Status tone="neutral">not built</Status>)}
          {/* "Build workspace image" button arrives with the image in M2. */}
        </dd>
      </dl>
    </Section>
  );
}
