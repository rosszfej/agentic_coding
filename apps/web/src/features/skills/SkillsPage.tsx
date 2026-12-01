import { lazy, Suspense, useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { SkillDetail, SkillSummary, SkillVersion } from "@ac2/shared";
import { Button, Section, Status, StatusWord } from "../../components/ui";
import { errorText } from "../../lib/api";
import { useProjects } from "../projects/api";
import {
  useCreateSkill,
  useImportSkills,
  useOverrides,
  useResetSkill,
  useRestoreSkill,
  useSaveSkill,
  useSetOverride,
  useSkill,
  useSkills,
} from "./api";

const CodeEditor = lazy(() => import("../../lib/monaco").then((m) => ({ default: m.CodeEditor })));
const CodeDiff = lazy(() => import("../../lib/monaco").then((m) => ({ default: m.CodeDiff })));

const NEW_SKILL = `---
name: my-library-skill
description: What this skill teaches and when an agent should load it.
ac2-kind: library
---

# My library skill

Conventions, checklists or examples the agents should follow.
`;

/** Skills page (SPEC §6.3, §9.1): list + editor, preview, history, diff, restore, reset, import/export. */
export function SkillsPage() {
  const skills = useSkills();
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const name = selected ?? skills.data?.[0]?.name ?? null;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-pixel text-[16px] uppercase">Skills</h1>
        <ImportExport />
      </div>
      <div className="grid grid-cols-1 gap-7 lg:grid-cols-[minmax(16rem,1fr)_3fr]">
        <Section title="All skills">
          {skills.isPending && <Status tone="neutral">Loading…</Status>}
          {skills.error && <Status tone="error">{skills.error.message}</Status>}
          <ul className="flex flex-col gap-2" aria-label="Skills">
            {skills.data?.map((s) => (
              <li key={s.name}>
                <SkillListItem skill={s} active={!creating && s.name === name} onSelect={() => (setSelected(s.name), setCreating(false))} />
              </li>
            ))}
          </ul>
          <Button variant="secondary" onClick={() => setCreating(true)}>
            New library skill
          </Button>
        </Section>
        {creating ? (
          <NewSkill onCreated={(n) => (setSelected(n), setCreating(false))} />
        ) : (
          name && <SkillEditor key={name} name={name} />
        )}
      </div>
    </div>
  );
}

function SkillListItem({ skill, active, onSelect }: { skill: SkillSummary; active: boolean; onSelect: () => void }) {
  return (
    <button type="button" aria-current={active} onClick={onSelect} className={`w-full p-2 text-left ${active ? "bg-accent text-bg" : "bg-bg hover:text-accent"}`}>
      <span className="px-label block">{skill.name}</span>
      <span className={active ? "" : "text-text-dim"}>
        {skill.kind} · v{skill.latest.number} · {new Date(skill.latest.createdAt).toLocaleDateString()}
      </span>
    </button>
  );
}

function SkillEditor({ name }: { name: string }) {
  const skill = useSkill(name);
  const projects = useProjects();
  const [scope, setScope] = useState<string>("global");
  const [draft, setDraft] = useState<string | null>(null);
  const [mode, setMode] = useState<"edit" | "preview" | "history">("edit");
  const save = useSaveSkill(name);
  const reset = useResetSkill(name);

  useEffect(() => setDraft(null), [skill.data?.latest.id]);
  if (skill.isPending) return <Status tone="neutral">Loading {name}…</Status>;
  if (skill.error) return <Status tone="error">{skill.error.message}</Status>;
  const s = skill.data;
  const text = draft ?? s.content;
  const dirty = draft !== null && draft !== s.content;

  return (
    <Section title={`${s.name} · v${s.latest.number}`}>
      <p className="text-text-dim">
        {s.kind === "role" ? `Role skill of the ${s.agent} agent.` : "Library skill: attach it to agents on the Agents page."} {s.description}
      </p>

      <label className="flex flex-wrap items-center gap-3">
        <span className="px-label text-text-dim">Scope</span>
        <select className="min-h-11 bg-void px-2" value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="global">All projects (global)</option>
          {projects.data?.map((p) => (
            <option key={p.id} value={p.id}>
              Project: {p.name}
            </option>
          ))}
        </select>
      </label>
      {scope !== "global" && <ProjectOverride projectId={scope} skill={s} draft={dirty ? text : null} />}

      <div role="tablist" aria-label="Skill view" className="flex flex-wrap gap-2">
        {(["edit", "preview", "history"] as const).map((m) => (
          <Button key={m} role="tab" aria-selected={mode === m} variant={mode === m ? "primary" : "secondary"} onClick={() => setMode(m)}>
            {m === "edit" ? "Edit" : m === "preview" ? "Preview" : `History (${s.versions.length})`}
          </Button>
        ))}
      </div>

      {mode === "edit" && (
        <Suspense fallback={<Status tone="neutral">Loading editor…</Status>}>
          <CodeEditor path={`${s.name}/SKILL.md`} value={text} onChange={setDraft} />
        </Suspense>
      )}
      {mode === "preview" && (
        <article className="doc max-h-[60vh] overflow-auto bg-void p-4">
          <Markdown remarkPlugins={[remarkGfm]}>{text.replace(/^---[\s\S]*?\n---\n?/, "")}</Markdown>
        </article>
      )}
      {mode === "history" && <History skill={s} />}

      {scope === "global" && (
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={!dirty || save.isPending} onClick={() => save.mutate(text)}>
            Save as v{(s.latest.number ?? 0) + 1}
          </Button>
          <Button variant="secondary" disabled={!dirty} onClick={() => setDraft(null)}>
            Discard
          </Button>
          {s.isDefault && (
            <Button variant="secondary" disabled={reset.isPending} onClick={() => reset.mutate()}>
              Reset to default
            </Button>
          )}
          {dirty && <StatusWord word="UNSAVED" tone="accent" />}
          {save.error && <Status tone="error">{errorText(save.error)}</Status>}
          {reset.error && <Status tone="error">{errorText(reset.error)}</Status>}
        </div>
      )}
    </Section>
  );
}

function History({ skill }: { skill: SkillDetail }) {
  const restore = useRestoreSkill(skill.name);
  const globals = skill.versions.filter((v) => v.number !== null);
  const [left, setLeft] = useState<string>(globals[1]?.id ?? globals[0]!.id);
  const [right, setRight] = useState<string>(globals[0]!.id);
  const byId = new Map(skill.versions.map((v) => [v.id, v]));
  const label = (v: SkillVersion) => (v.number ? `v${v.number}` : "project copy");

  return (
    <div className="flex flex-col gap-3">
      <ol className="flex max-h-60 flex-col gap-1 overflow-auto" aria-label="Versions">
        {skill.versions.map((v) => (
          <li key={v.id} className="flex flex-wrap items-center gap-3 bg-bg px-2 py-1">
            <span className="px-label">{label(v)}</span>
            <span className="text-text-dim">
              {v.source} · {new Date(v.createdAt).toLocaleString()}
            </span>
            {v.number !== null && v.id !== skill.latest.id && (
              <Button variant="secondary" className="ml-auto" disabled={restore.isPending} onClick={() => restore.mutate(v.id)}>
                Restore {label(v)}
              </Button>
            )}
            {v.id === skill.latest.id && <span className="ml-auto"><StatusWord word="CURRENT" tone="ok" /></span>}
          </li>
        ))}
      </ol>
      {restore.error && <Status tone="error">{errorText(restore.error)}</Status>}
      <div className="flex flex-wrap items-center gap-3">
        <span className="px-label text-text-dim">Compare</span>
        {[{ value: left, set: setLeft, name: "Compare from" }, { value: right, set: setRight, name: "Compare to" }].map((c) => (
          <select key={c.name} aria-label={c.name} className="min-h-11 bg-void px-2" value={c.value} onChange={(e) => c.set(e.target.value)}>
            {skill.versions.map((v) => (
              <option key={v.id} value={v.id}>
                {label(v)}
              </option>
            ))}
          </select>
        ))}
      </div>
      <Suspense fallback={<Status tone="neutral">Loading diff…</Status>}>
        <CodeDiff path={`${skill.name}/SKILL.md`} original={byId.get(left)?.content ?? ""} modified={byId.get(right)?.content ?? ""} />
      </Suspense>
    </div>
  );
}

function ProjectOverride({ projectId, skill, draft }: { projectId: string; skill: SkillDetail; draft: string | null }) {
  const overrides = useOverrides(projectId);
  const set = useSetOverride(projectId, skill.name);
  const current = overrides.data?.find((o) => o.skill === skill.name);
  const [pin, setPin] = useState(skill.latest.id);
  const globals = skill.versions.filter((v) => v.number !== null);

  return (
    <div className="flex flex-col gap-2 bg-bg p-3" role="group" aria-label="Project override">
      <p>
        This project uses{" "}
        <strong className="text-accent">
          {!current?.versionId ? `the latest global version (v${skill.latest.number})` : current.projectCopy ? "its own copy" : `pinned v${current.versionNumber}`}
        </strong>
        .
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <select aria-label="Version to pin" className="min-h-11 bg-void px-2" value={pin} onChange={(e) => setPin(e.target.value)}>
          {globals.map((v) => (
            <option key={v.id} value={v.id}>
              v{v.number}
            </option>
          ))}
        </select>
        <Button variant="secondary" disabled={set.isPending} onClick={() => set.mutate({ versionId: pin })}>
          Pin for project
        </Button>
        <Button variant="secondary" disabled={set.isPending || !draft} onClick={() => draft && set.mutate({ content: draft })}>
          Save edits as project copy
        </Button>
        <Button variant="secondary" disabled={set.isPending || !current?.versionId} onClick={() => set.mutate({ clear: true })}>
          Use latest global
        </Button>
      </div>
      {set.error && <Status tone="error">{errorText(set.error)}</Status>}
    </div>
  );
}

function NewSkill({ onCreated }: { onCreated: (name: string) => void }) {
  const [text, setText] = useState(NEW_SKILL);
  const create = useCreateSkill();
  return (
    <Section title="New library skill">
      <Suspense fallback={<Status tone="neutral">Loading editor…</Status>}>
        <CodeEditor path="new/SKILL.md" value={text} onChange={setText} />
      </Suspense>
      <div className="flex items-center gap-3">
        <Button disabled={create.isPending} onClick={() => create.mutate(text, { onSuccess: (s) => onCreated(s.name) })}>
          Create
        </Button>
        {create.error && <Status tone="error">{errorText(create.error)}</Status>}
      </div>
    </Section>
  );
}

function ImportExport() {
  const imp = useImportSkills();
  const input = useRef<HTMLInputElement>(null);
  const r = imp.data;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <a href="/api/skills/export" download className="flex min-h-11 items-center bg-text px-4 font-pixel text-[10px] uppercase text-bg px-shadow">
        Export zip
      </a>
      <Button variant="secondary" disabled={imp.isPending} onClick={() => input.current?.click()}>
        Import zip
      </Button>
      <input
        ref={input}
        type="file"
        accept=".zip,application/zip"
        className="sr-only"
        aria-label="Skills zip to import"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) imp.mutate(f);
          e.target.value = "";
        }}
      />
      {r && (
        <Status tone={r.errors.length ? "error" : "ok"}>
          Imported: {r.created.length} new, {r.updated.length} updated, {r.unchanged.length} unchanged
          {r.errors.length ? `; ${r.errors.length} rejected (${r.errors.map((e) => `${e.path}: ${e.message}`).join("; ")})` : ""}
        </Status>
      )}
      {imp.error && <Status tone="error">{errorText(imp.error)}</Status>}
    </div>
  );
}
