import { useEffect, useState } from "react";
import { GATE_IDS, GlobalSettings, type GateId } from "@ac2/shared";
import { Button, Checkbox, Field, Section, Status, TextArea, TextInput } from "../../components/ui";
import { useUpdateSettings } from "./api";

type Editable = Omit<GlobalSettings, "llmMode">;

const GATE_LABELS: Record<GateId, string> = {
  spec: "Spec approval",
  test_plan: "Test plan approval",
  fix_round: "Before each fix round",
  final: "Final approval",
};

/** Global defaults for new projects, concurrency and container limits (SPEC §9.1 Settings). */
export function DefaultsSection({ settings }: { settings: GlobalSettings }) {
  // The form holds only the editable fields; llmMode belongs to the LLM access section.
  const [form, setForm] = useState<Editable>(() => stripMode(settings));
  // Raw textarea text, so typing a newline is not swallowed; parsed into the list on change.
  const [allowlistText, setAllowlistText] = useState(settings.egressAllowlist.join("\n"));
  const update = useUpdateSettings();
  useEffect(() => {
    setForm(stripMode(settings));
    setAllowlistText(settings.egressAllowlist.join("\n"));
  }, [settings]);

  const parsed = GlobalSettings.omit({ llmMode: true }).safeParse(form);
  const dirty = JSON.stringify(form) !== JSON.stringify(stripMode(settings));

  const num = (get: (f: Editable) => number, set: (f: Editable, v: number) => Editable) => ({
    type: "number" as const,
    value: Number.isFinite(get(form)) ? get(form) : "",
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm(set(form, e.target.valueAsNumber)),
  });

  return (
    <Section title="Defaults & limits" description="Gate defaults apply to new projects; each project can override them.">
      <fieldset>
        <legend className="px-label text-text-dim">Approval gates</legend>
        <div className="mt-1 flex flex-wrap gap-4">
          {GATE_IDS.map((g) => (
            <Checkbox
              key={g}
              label={GATE_LABELS[g]}
              checked={form.gateDefaults[g]}
              onChange={(e) => setForm({ ...form, gateDefaults: { ...form.gateDefaults, [g]: e.target.checked } })}
            />
          ))}
        </div>
      </fieldset>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Max fix rounds">
          <TextInput min={0} {...num((f) => f.maxFixRounds, (f, v) => ({ ...f, maxFixRounds: v }))} />
        </Field>
        <Field label="Max concurrent runs (global)">
          <TextInput min={1} {...num((f) => f.maxConcurrentRuns, (f, v) => ({ ...f, maxConcurrentRuns: v }))} />
        </Field>
        <Field label="Max parallel agents (per project)">
          <TextInput min={1} {...num((f) => f.maxParallelAgents, (f, v) => ({ ...f, maxParallelAgents: v }))} />
        </Field>
        <Field label="Container CPUs">
          <TextInput min={0.5} step={0.5} {...num((f) => f.container.cpus, (f, v) => ({ ...f, container: { ...f.container, cpus: v } }))} />
        </Field>
        <Field label="Container memory (MB)">
          <TextInput min={512} step={256} {...num((f) => f.container.memoryMb, (f, v) => ({ ...f, container: { ...f.container, memoryMb: v } }))} />
        </Field>
        <Field label="Max runs per chat message">
          <TextInput min={1} {...num((f) => f.maxRunsPerUserMessage, (f, v) => ({ ...f, maxRunsPerUserMessage: v }))} />
        </Field>
        <Field label="Container idle stop (min)">
          <TextInput min={1} {...num((f) => f.container.idleStopMinutes, (f, v) => ({ ...f, container: { ...f.container, idleStopMinutes: v } }))} />
        </Field>
      </div>

      <Field
        label="Egress allowlist"
        hint="One domain per line; *.example.com matches subdomains. Containers can reach nothing else (the LLM goes through the ac2 proxy)."
      >
        <TextArea
          rows={3}
          value={allowlistText}
          onChange={(e) => {
            setAllowlistText(e.target.value);
            setForm({ ...form, egressAllowlist: e.target.value.split("\n").map((l) => l.trim()).filter(Boolean) });
          }}
        />
      </Field>

      <div className="flex items-center gap-2">
        <Button disabled={!dirty || !parsed.success || update.isPending} onClick={() => parsed.success && update.mutate({ settings: parsed.data })}>
          Save defaults
        </Button>
        <Button
          variant="secondary"
          disabled={!dirty}
          onClick={() => {
            setForm(stripMode(settings));
            setAllowlistText(settings.egressAllowlist.join("\n"));
          }}
        >
          Discard
        </Button>
        {!parsed.success && <Status tone="error">{parsed.error.issues[0]?.path.join(".")}: {parsed.error.issues[0]?.message}</Status>}
        {update.error && <Status tone="error">{update.error.message}</Status>}
        {update.isSuccess && !dirty && <Status tone="ok">Saved</Status>}
      </div>
    </Section>
  );
}

function stripMode({ llmMode: _ignored, ...rest }: GlobalSettings): Editable {
  return rest;
}
