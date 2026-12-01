/** Stand-in for pages delivered by later milestones (SPEC §13). */
export function Placeholder({ title, milestone }: { title: string; milestone: string }) {
  return (
    <div>
      <h1 className="font-pixel text-[16px] uppercase">{title}</h1>
      <p className="mt-4 text-text-dim">Arrives in {milestone}.</p>
    </div>
  );
}
