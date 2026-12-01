import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { GATE_IDS, type GateId, type Gates } from "@ac2/shared";
import { Hearts } from "../../components/pixel/Hearts";
import { StageMap } from "../../components/pixel/StageMap";
import { Button, Checkbox, Field, Section, Status, TextArea, TextInput } from "../../components/ui";
import { useSettings } from "../settings/api";
import { useCreateProject, useProjects } from "./api";
import { PHASE_LABEL } from "./status";

/** Projects page (SPEC §9.1): grid of pixel panels + New project dialog. */
export function ProjectsPage() {
  const projects = useProjects();
  const [creating, setCreating] = useState(false);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h1 className="font-pixel text-[16px] uppercase">Projects</h1>
        <Button onClick={() => setCreating(true)}>New project</Button>
      </div>
      {creating && <NewProjectDialog onClose={() => setCreating(false)} />}
      {projects.isPending && <Status tone="neutral">Loading…</Status>}
      {projects.error && <Status tone="error">{projects.error.message}</Status>}
      {projects.data?.length === 0 && <p className="text-text-dim">No projects yet. Start one from an idea.</p>}
      <ul className="grid grid-cols-1 gap-7 sm:grid-cols-2 xl:grid-cols-3">
        {projects.data?.map((p) => (
          <li key={p.id}>
            <Link to={`/projects/${p.id}`} className="block focus-visible:outline-none" aria-label={`Open ${p.name}`}>
              <Section title={p.name}>
                <StageMap phase={p.phase} size="mini" />
                <p className="px-label text-accent">{PHASE_LABEL[p.phase]}</p>
                <Hearts used={p.fixRoundsUsed} max={p.maxFixRounds} compact />
                <p className="text-text-dim">Last activity {new Date(p.updatedAt).toLocaleString()}</p>
              </Section>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const settings = useSettings();
  const create = useCreateProject();
  const navigate = useNavigate();
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");
  const [idea, setIdea] = useState("");
  const [gates, setGates] = useState<Gates | null>(null);
  const [maxFixRounds, setMaxFixRounds] = useState<number | null>(null);

  useEffect(() => {
    const d = dialog.current;
    if (!d || d.open) return;
    if (typeof d.showModal === "function") d.showModal();
    if (!d.open) d.setAttribute("open", ""); // environments without <dialog> support
  }, []);
  const defaults = settings.data?.settings;
  const g = gates ?? defaults?.gateDefaults;
  const rounds = maxFixRounds ?? defaults?.maxFixRounds ?? 5;

  const submit = () =>
    create.mutate(
      { name: name.trim(), idea: idea.trim(), gates: g, maxFixRounds: rounds },
      { onSuccess: (p) => navigate(`/projects/${p.id}`) },
    );

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      aria-labelledby="new-project-title"
      className="m-auto w-full max-w-2xl bg-transparent p-2 text-text backdrop:bg-void/80"
    >
      <form
        method="dialog"
        className="px-panel flex flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2 id="new-project-title" className="px-title">
          New project
        </h2>
        <div className="flex flex-col gap-4 p-4">
          <Field label="Name">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} autoFocus />
          </Field>
          <Field label="Idea" hint="What should the app do? The Orchestrator starts from this.">
            <TextArea value={idea} onChange={(e) => setIdea(e.target.value)} required rows={5} />
          </Field>
          {g && (
            <fieldset>
              <legend className="px-label text-text-dim">Ask me before</legend>
              {GATE_IDS.map((gate: GateId) => (
                <Checkbox
                  key={gate}
                  label={{ spec: "Spec", test_plan: "Test plan", fix_round: "Each fix round", final: "Final delivery" }[gate]}
                  checked={g[gate]}
                  onChange={(e) => setGates({ ...g, [gate]: e.target.checked })}
                />
              ))}
            </fieldset>
          )}
          <Field label="Fix-round limit">
            <TextInput type="number" min={0} max={100} value={rounds} onChange={(e) => setMaxFixRounds(e.target.valueAsNumber || 0)} className="!max-w-32" />
          </Field>
          <div className="flex gap-3">
            <Button type="submit" disabled={!name.trim() || !idea.trim() || create.isPending}>
              Start
            </Button>
            <Button variant="secondary" onClick={() => dialog.current?.close() ?? onClose()}>
              Cancel
            </Button>
          </div>
          {create.error && <Status tone="error">{create.error.message}</Status>}
        </div>
      </form>
    </dialog>
  );
}
