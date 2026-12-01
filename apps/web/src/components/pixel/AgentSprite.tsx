import type { AgentId } from "@ac2/shared";

/**
 * The five agent sprites on a 12×12 grid (source of truth: docs/design/agents.svg).
 * Told apart by silhouette as well as colour, so they work without colour too.
 */
const SPRITES: Record<AgentId, { color: string; body: string; face: string; glint?: string }> = {
  orchestrator: {
    color: "#FFCD75",
    body: "M2 0h1v1h-1z M5 0h2v1h-2z M9 0h1v1h-1z M2 1h8v1h-8z M2 2h8v1h-8z M1 3h10v5h-10z M2 8h8v1h-8z M4 9h4v1h-4z M1 10h10v2h-10z",
    face: "M3 4h2v2h-2z M7 4h2v2h-2z M4 7h4v1h-4z",
  },
  specifier: {
    color: "#73EFF7",
    body: "M5 0h2v2h-2z M2 2h8v1h-8z M1 3h10v5h-10z M2 8h8v1h-8z M4 9h4v1h-4z M1 10h10v2h-10z",
    face: "M3 4h2v1h-2z M7 4h2v1h-2z M4 7h4v1h-4z",
  },
  test_writer: {
    color: "#A7F070",
    body: "M3 0h1v2h-1z M8 0h1v2h-1z M2 2h8v1h-8z M1 3h10v5h-10z M2 8h8v1h-8z M4 9h4v1h-4z M1 10h10v2h-10z",
    face: "M3 4h2v2h-2z M7 4h2v2h-2z M5 7h2v1h-2z",
  },
  coder: {
    color: "#EF7D57",
    body: "M3 1h6v1h-6z M2 2h8v1h-8z M1 3h10v5h-10z M2 8h8v1h-8z M4 9h4v1h-4z M1 10h10v2h-10z",
    face: "M2 4h4v2h-4z M7 4h3v2h-3z M4 7h4v1h-4z",
    glint: "M3 4h2v1h-2z M8 4h1v1h-1z",
  },
  tester: {
    color: "#C99CF5",
    body: "M5 1h2v1h-2z M0 4h1v3h-1z M11 4h1v3h-1z M2 2h8v1h-8z M1 3h10v5h-10z M2 8h8v1h-8z M4 9h4v1h-4z M1 10h10v2h-10z",
    face: "M3 4h2v2h-2z M7 4h2v2h-2z M3 7h6v1h-6z",
  },
};

export const AGENT_LABEL: Record<AgentId, string> = {
  orchestrator: "Orchestrator",
  specifier: "Specifier",
  test_writer: "Test writer",
  coder: "Coder",
  tester: "Tester",
};

/** Sizes are integer multiples of the 12-cell grid (24, 48, 84, 96 px). */
export function AgentSprite({
  agent,
  size = 48,
  decorative = false,
  animate = false,
}: {
  agent: AgentId;
  size?: 24 | 48 | 84 | 96;
  decorative?: boolean;
  animate?: boolean;
}) {
  const s = SPRITES[agent];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      shapeRendering="crispEdges"
      className={animate ? "sprite-idle" : undefined}
      {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": AGENT_LABEL[agent] })}
    >
      <path fill={s.color} d={s.body} />
      <path fill="#1A1C2C" d={s.face} />
      {s.glint && <path fill="#73EFF7" d={s.glint} />}
    </svg>
  );
}
