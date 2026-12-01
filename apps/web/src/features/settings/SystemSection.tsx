import type { SettingsResponse } from "@ac2/shared";
import { Button, Section, Status } from "../../components/ui";
import { useBuildImage, useDockerStatus } from "./api";

export function SystemSection({ server }: { server: SettingsResponse["server"] }) {
  const docker = useDockerStatus();
  const build = useBuildImage();
  const d = docker.data;
  const building = d?.build.state === "building";

  return (
    <Section title="System">
      <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2">
        <dt className="px-label text-text-dim">Data directory</dt>
        <dd>
          <code>{server.dataDir}</code>
        </dd>
        <dt className="px-label text-text-dim">Listening on</dt>
        <dd>
          <code>
            {server.host}:{server.port}
          </code>
        </dd>
        <dt className="px-label text-text-dim">Docker</dt>
        <dd>
          {docker.isPending ? (
            <Status tone="neutral">Checking…</Status>
          ) : d?.available ? (
            <Status tone="ok">Running (v{d.version})</Status>
          ) : (
            <Status tone="error">Not reachable{d?.error ? `: ${d.error}` : ""}</Status>
          )}
        </dd>
        <dt className="px-label text-text-dim">Workspace image</dt>
        <dd>
          <code>{d?.workspaceImage.name ?? "ac2-workspace:latest"}</code>{" "}
          {d && (d.workspaceImage.present ? <Status tone="ok">present</Status> : <Status tone="neutral">not built</Status>)}
        </dd>
      </dl>
      <div className="flex items-center gap-2">
        <Button disabled={!d?.available || building || build.isPending} onClick={() => build.mutate()}>
          {building ? "Building…" : d?.workspaceImage.present ? "Rebuild workspace image" : "Build workspace image"}
        </Button>
        {d?.build.state === "succeeded" && <Status tone="ok">Build finished</Status>}
        {d?.build.state === "failed" && <Status tone="error">Build failed: {d.build.error}</Status>}
        {build.error && <Status tone="error">{build.error.message}</Status>}
      </div>
      {d && d.build.logTail.length > 0 && (
        <pre aria-label="Image build log" className="max-h-64 overflow-auto bg-void p-2 font-mono text-[13px] text-text-dim">
          {d.build.logTail.join("\n")}
        </pre>
      )}
    </Section>
  );
}
