import { Fragment } from "react";
import type { Phase, SubAgentId } from "@ac2/shared";

const STAGES = ["IDEA", "SPEC", "TESTS", "BUILD", "VERIFY", "DONE"] as const;
type Stage = (typeof STAGES)[number];

const PHASE_STAGE: Record<Exclude<Phase, "awaiting_user" | "stopped">, Stage> = {
  idea: "IDEA",
  specifying: "SPEC",
  test_planning: "TESTS",
  building: "BUILD",
  fixing: "BUILD",
  verifying: "VERIFY",
  done: "DONE",
};

const AGENT_STAGE: Record<SubAgentId, Stage> = { specifier: "SPEC", test_writer: "TESTS", coder: "BUILD", tester: "VERIFY" };

/**
 * Phase → stage (DESIGN §7). `awaiting_user` and `stopped` keep the current block; since the
 * phase before them is not stored, it is taken from the agent of the latest run.
 */
export function stageOf(phase: Phase, lastRunAgent?: SubAgentId | null): Stage {
  if (phase === "awaiting_user" || phase === "stopped") return lastRunAgent ? AGENT_STAGE[lastRunAgent] : "IDEA";
  return PHASE_STAGE[phase];
}

export function StageMap({
  phase,
  lastRunAgent,
  fixRound,
  size = "full",
}: {
  phase: Phase;
  lastRunAgent?: SubAgentId | null;
  /** 1-based fix round shown on BUILD while fixing. */
  fixRound?: number;
  size?: "full" | "mini";
}) {
  const current = stageOf(phase, lastRunAgent);
  const currentIdx = STAGES.indexOf(current);
  const label = `Stage: ${current}${phase === "awaiting_user" ? " (waiting for you)" : ""}${phase === "stopped" ? " (stopped)" : ""}`;
  const mini = size === "mini";

  return (
    <ol role="img" aria-label={label} className={`flex items-center ${mini ? "gap-0" : "gap-0 py-2"}`}>
      {STAGES.map((stage, i) => {
        const state = i < currentIdx ? "done" : i === currentIdx ? "current" : "ahead";
        const text = stage === "BUILD" && phase === "fixing" && fixRound ? `FIX ${fixRound}` : stage;
        const fill =
          state === "done"
            ? "bg-ok text-bg"
            : state === "current"
              ? phase === "stopped"
                ? "bg-danger text-text px-border"
                : `bg-accent text-bg px-border ${phase === "awaiting_user" ? "blink-frame outline-4 outline-text" : ""}`
              : `bg-bg text-text-dim ${mini ? "outline-2 -outline-offset-2" : "outline-4 -outline-offset-4"} outline-line`;
        return (
          <Fragment key={stage}>
            {i > 0 && <span aria-hidden className={`${mini ? "h-1 w-2" : "h-2 w-6"} ${i <= currentIdx ? "bg-ok" : "bg-line"}`} />}
            <li
              aria-hidden
              className={`font-pixel uppercase ${fill} ${
                mini ? "h-3 w-5" : state === "current" ? "px-4 py-3 text-[12px]" : "px-3 py-2 text-[10px]"
              }`}
            >
              {/* Mini map: blocks only; the stage is in the aria-label and the phase word next to it. */}
              {!mini && state === "current" && "> "}
              {!mini && text}
            </li>
          </Fragment>
        );
      })}
    </ol>
  );
}
