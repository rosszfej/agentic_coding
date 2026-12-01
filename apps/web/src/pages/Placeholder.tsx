import { useParams } from "react-router";

/** Stand-in for pages delivered by later milestones (SPEC §13). */
export function Placeholder({ title, milestone }: { title: string; milestone: string }) {
  return (
    <div>
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">Arrives in {milestone}.</p>
    </div>
  );
}

export function ProjectWorkspacePlaceholder() {
  const { projectId } = useParams();
  return <Placeholder title={`Project ${projectId ?? ""}`} milestone="M3–M4" />;
}
