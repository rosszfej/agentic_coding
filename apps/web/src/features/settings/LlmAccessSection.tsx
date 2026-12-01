import { useState } from "react";
import type { LlmMode, SecretKey, SecretStatus, SettingsResponse } from "@ac2/shared";
import { Button, Field, Section, Status, TextInput } from "../../components/ui";
import { useTestConnection, useUpdateSettings } from "./api";

const MODES: { mode: LlmMode; label: string; secret: SecretKey; secretLabel: string; hint: string }[] = [
  {
    mode: "api_key",
    label: "API key",
    secret: "anthropicApiKey",
    secretLabel: "Anthropic API key",
    hint: "Pay-as-you-go via the Claude Console. Passed to runs as ANTHROPIC_API_KEY.",
  },
  {
    mode: "subscription",
    label: "Claude subscription",
    secret: "claudeOauthToken",
    secretLabel: "Claude Code OAuth token",
    hint: "Run `claude setup-token` on this machine and paste the token. Personal use only: never expose this mode to other people.",
  },
];

export function LlmAccessSection({ data }: { data: SettingsResponse }) {
  const update = useUpdateSettings();
  const active = data.settings.llmMode;

  return (
    <Section title="LLM access" description="Exactly one mode is active; switching applies to new runs without a restart.">
      <fieldset className="flex gap-6">
        <legend className="sr-only">Active mode</legend>
        {MODES.map((m) => (
          <label key={m.mode} className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="llmMode"
              checked={active === m.mode}
              disabled={update.isPending}
              onChange={() => update.mutate({ settings: { llmMode: m.mode } })}
            />
            {m.label}
          </label>
        ))}
      </fieldset>

      {MODES.map((m) => (
        <CredentialRow
          key={m.mode}
          mode={m.mode}
          secret={m.secret}
          label={m.secretLabel}
          hint={m.hint}
          status={data.secrets[m.secret]}
          active={active === m.mode}
        />
      ))}
    </Section>
  );
}

function CredentialRow(props: {
  mode: LlmMode;
  secret: SecretKey;
  label: string;
  hint: string;
  status: SecretStatus;
  active: boolean;
}) {
  const [value, setValue] = useState("");
  const update = useUpdateSettings();
  const test = useTestConnection();

  const save = (next: string | null) =>
    update.mutate({ secrets: { [props.secret]: next } }, { onSuccess: () => setValue("") });

  return (
    <div className="border-t border-neutral-200 pt-3 dark:border-neutral-800">
      <Field
        label={`${props.label}${props.active ? " (active)" : ""}`}
        hint={
          <>
            {props.hint} Current: <code>{props.status.set ? props.status.masked : "not set"}</code>
          </>
        }
      >
        <TextInput
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={props.status.set ? "Paste a new value to replace" : "Paste value"}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </Field>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button disabled={!value.trim() || update.isPending} onClick={() => save(value.trim())}>
          Save
        </Button>
        <Button variant="secondary" disabled={!props.status.set || update.isPending} onClick={() => save(null)}>
          Clear
        </Button>
        <Button variant="secondary" disabled={!props.status.set || test.isPending} onClick={() => test.mutate(props.mode)}>
          {test.isPending ? "Testing…" : "Test connection"}
        </Button>
        {test.data &&
          (test.data.ok ? (
            <Status tone="ok">OK ({Math.round(test.data.durationMs)} ms)</Status>
          ) : (
            <Status tone="error">Failed: {test.data.error}</Status>
          ))}
        {test.error && <Status tone="error">{test.error.message}</Status>}
        {update.error && <Status tone="error">{update.error.message}</Status>}
      </div>
    </div>
  );
}
