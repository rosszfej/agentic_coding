import { GATE_IDS, type GateId, type Project, type ProjectLiveStatus } from "@ac2/shared";
import { Hearts } from "../../components/pixel/Hearts";
import { Button, Checkbox, Section, Status } from "../../components/ui";
import { useAddFixRounds, useStopProject, useUpdateProject } from "./api";
import { PHASE_LABEL } from "./status";

const GATE_LABEL: Record<GateId, string> = {
  spec: "Spec",
  test_plan: "Test plan",
  fix_round: "Each fix round",
  final: "Final",
};

/** Right column (DESIGN §8): phase, hearts, gate toggles, container, Stop all. */
export function StatusPanel({ project, live }: { project: Project; live: ProjectLiveStatus | undefined }) {
  const update = useUpdateProject(project.id);
  const addRounds = useAddFixRounds(project.id);
  const stop = useStopProject(project.id);
  const outOfRounds = project.fixRoundsUsed >= project.maxFixRounds;
  const active = (live?.activeRunIds.length ?? 0) > 0 || live?.orchestratorBusy;

  return (
    <Section title="Status">
      <div>
        <span className="px-label text-text-dim">Phase</span>
        <p
          className={`mt-2 font-pixel text-[20px] [text-shadow:4px_4px_0_var(--void)] ${
            project.phase === "stopped" ? "text-danger-text" : "text-accent"
          }`}
        >
          {PHASE_LABEL[project.phase]}
        </p>
      </div>

      <Hearts used={project.fixRoundsUsed} max={project.maxFixRounds} />
      {outOfRounds && (
        <Button variant="secondary" disabled={addRounds.isPending} onClick={() => addRounds.mutate(2)}>
          Allow 2 more fix rounds
        </Button>
      )}

      <fieldset>
        <legend className="px-label text-text-dim">Gates</legend>
        {GATE_IDS.map((g) => (
          <Checkbox
            key={g}
            label={GATE_LABEL[g]}
            checked={project.gates[g]}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ gates: { [g]: e.target.checked } })}
          />
        ))}
      </fieldset>

      <div>
        <span className="px-label text-text-dim">Container</span>
        <p>{project.containerId ? `ac2-ws-${project.id.slice(0, 8)}…` : "not created yet"}</p>
        {project.previewPort && <p className="text-text-dim">preview port {project.previewPort}</p>}
      </div>

      <Button variant="danger" disabled={!active || stop.isPending} onClick={() => stop.mutate()}>
        Stop all
      </Button>
      {(update.error ?? addRounds.error ?? stop.error) && (
        <Status tone="error">{(update.error ?? addRounds.error ?? stop.error)!.message}</Status>
      )}
    </Section>
  );
}
