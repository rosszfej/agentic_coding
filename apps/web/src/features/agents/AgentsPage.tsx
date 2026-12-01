import { useEffect, useState } from "react";
import { KNOWN_MODELS, KNOWN_TOOLS, type AgentSettings } from "@ac2/shared";
import { AgentSprite, AGENT_LABEL } from "../../components/pixel/AgentSprite";
import { Button, Checkbox, Field, Section, Status, TextArea, TextInput } from "../../components/ui";
import { errorText } from "../../lib/api";
import { useAgents, useSkills, useUpdateAgent } from "../skills/api";

/** Agents page (SPEC §6.4, §9.1): per-agent model, limits, tools, library skills, write policy. */
export function AgentsPage() {
  const agents = useAgents();
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-pixel text-[16px] uppercase">Agents</h1>
      <p className="max-w-3xl text-text-dim">
        Always denied for every agent, not editable: <code>.claude/**</code>, <code>CLAUDE.md</code>, <code>.mcp.json</code>,{" "}
        <code>.git/**</code>. No agent gets WebFetch. The orchestrator only has the ac2 tools.
      </p>
      {agents.isPending && <Status tone="neutral">Loading…</Status>}
      {agents.error && <Status tone="error">{agents.error.message}</Status>}
      <datalist id="known-models">
        {KNOWN_MODELS.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <div className="grid grid-cols-1 gap-7 xl:grid-cols-2">
        {agents.data?.map((a) => <AgentCard key={a.agent} settings={a} />)}
      </div>
    </div>
  );
}

const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);

function AgentCard({ settings }: { settings: AgentSettings }) {
  const update = useUpdateAgent(settings.agent);
  const skills = useSkills();
  const [form, setForm] = useState(settings);
  const [allow, setAllow] = useState((settings.writePolicy?.allow ?? []).join("\n"));
  const [deny, setDeny] = useState((settings.writePolicy?.deny ?? []).join("\n"));
  useEffect(() => {
    setForm(settings);
    setAllow((settings.writePolicy?.allow ?? []).join("\n"));
    setDeny((settings.writePolicy?.deny ?? []).join("\n"));
  }, [settings]);

  const orchestrator = settings.agent === "orchestrator";
  const next: AgentSettings = { ...form, writePolicy: orchestrator ? null : { allow: lines(allow), deny: lines(deny) } };
  const dirty = JSON.stringify(next) !== JSON.stringify(settings);
  const toggle = (list: string[], item: string, on: boolean) => (on ? [...new Set([...list, item])] : list.filter((x) => x !== item));
  const { agent: _agent, ...body } = next;

  return (
    <Section title={AGENT_LABEL[settings.agent]}>
      <div className="flex items-center gap-3">
        <AgentSprite agent={settings.agent} size={48} decorative />
        <span className="text-text-dim">{orchestrator ? "Talks to you and delegates; runs on the host with ac2 tools only." : "Runs inside the project's container."}</span>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Model">
          <TextInput list="known-models" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} />
        </Field>
        <Field label={orchestrator ? "Max turns / message" : "Max turns"}>
          <TextInput type="number" min={1} value={form.maxTurns} onChange={(e) => setForm({ ...form, maxTurns: e.target.valueAsNumber || 1 })} />
        </Field>
        {!orchestrator && (
          <Field label="Timeout (min)">
            <TextInput
              type="number"
              min={1}
              value={form.timeoutS ? Math.round(form.timeoutS / 60) : ""}
              onChange={(e) => setForm({ ...form, timeoutS: (e.target.valueAsNumber || 1) * 60 })}
            />
          </Field>
        )}
      </div>

      {!orchestrator && (
        <>
          <fieldset>
            <legend className="px-label text-text-dim">Allowed tools</legend>
            <div className="grid grid-cols-2 sm:grid-cols-3">
              {KNOWN_TOOLS.map((t) => (
                <Checkbox key={t} label={t} checked={form.allowedTools.includes(t)} onChange={(e) => setForm({ ...form, allowedTools: toggle(form.allowedTools, t, e.target.checked) })} />
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="px-label text-text-dim">Library skills</legend>
            {skills.data
              ?.filter((s) => s.kind === "library")
              .map((s) => (
                <Checkbox
                  key={s.name}
                  label={s.name}
                  checked={form.librarySkills.includes(s.name)}
                  onChange={(e) => setForm({ ...form, librarySkills: toggle(form.librarySkills, s.name, e.target.checked) })}
                />
              ))}
          </fieldset>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="May write (globs, one per line)">
              <TextArea rows={4} value={allow} onChange={(e) => setAllow(e.target.value)} />
            </Field>
            <Field label="May not write">
              <TextArea rows={4} value={deny} onChange={(e) => setDeny(e.target.value)} />
            </Field>
          </div>
        </>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={!dirty || update.isPending} onClick={() => update.mutate(body)}>
          Save
        </Button>
        <Button
          variant="secondary"
          disabled={!dirty}
          onClick={() => {
            setForm(settings);
            setAllow((settings.writePolicy?.allow ?? []).join("\n"));
            setDeny((settings.writePolicy?.deny ?? []).join("\n"));
          }}
        >
          Discard
        </Button>
        {update.isSuccess && !dirty && <Status tone="ok">Saved</Status>}
        {update.error && <Status tone="error">{errorText(update.error)}</Status>}
      </div>
    </Section>
  );
}
