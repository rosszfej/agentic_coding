import { Status } from "../../components/ui";
import { useSettings } from "./api";
import { DefaultsSection } from "./DefaultsSection";
import { LlmAccessSection } from "./LlmAccessSection";
import { SystemSection } from "./SystemSection";

export function SettingsPage() {
  const { data, error, isPending } = useSettings();

  if (isPending) return <Status tone="neutral">Loading settings…</Status>;
  if (error) return <Status tone="error">Could not load settings: {error.message}</Status>;

  return (
    <div className="max-w-4xl space-y-6">
      <h1 className="text-2xl font-semibold">Settings</h1>
      <LlmAccessSection data={data} />
      <DefaultsSection settings={data.settings} />
      <SystemSection server={data.server} />
    </div>
  );
}
