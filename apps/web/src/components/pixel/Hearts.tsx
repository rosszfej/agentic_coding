const HEART = "M1 0h2v1h-2z M4 0h2v1h-2z M0 1h7v2h-7z M1 3h5v1h-5z M2 4h3v1h-3z M3 5h1v1h-1z";

/** Fix-round hearts (DESIGN §6): full = left, empty = used; always with the text. */
export function Hearts({ used, max, compact = false }: { used: number; max: number; compact?: boolean }) {
  const left = Math.max(0, max - used);
  const text = `FIX ROUNDS LEFT · ${left} OF ${max}`;
  return (
    <div className="flex flex-col gap-2">
      {max <= 10 && (
        <div aria-hidden className="flex flex-wrap gap-2">
          {Array.from({ length: max }, (_, i) => (
            <svg key={i} width={compact ? 21 : 28} height={compact ? 18 : 24} viewBox="0 0 7 6" shapeRendering="crispEdges">
              <path d={HEART} fill={i < left ? "var(--danger-text)" : "var(--line)"} />
            </svg>
          ))}
        </div>
      )}
      <span className="px-label text-text-dim">{text}</span>
    </div>
  );
}
