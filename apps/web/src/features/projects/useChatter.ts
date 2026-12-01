import { useEffect, useRef, useState } from "react";

const QUIET_MS = [2500, 7000] as const;
const SHOWN_MS = 2800;

/**
 * Speech-bubble timing: while `active`, a line pops up for a few seconds at random
 * intervals. Returns the line to show, or null. Silent under prefers-reduced-motion.
 */
export function useChatter(active: boolean, pick: () => string): string | null {
  const [line, setLine] = useState<string | null>(null);
  const pickRef = useRef(pick);
  pickRef.current = pick;

  useEffect(() => {
    if (!active || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let timer: ReturnType<typeof setTimeout>;
    const quiet = () => {
      setLine(null);
      timer = setTimeout(speak, QUIET_MS[0] + Math.random() * (QUIET_MS[1] - QUIET_MS[0]));
    };
    const speak = () => {
      setLine(pickRef.current());
      timer = setTimeout(quiet, SHOWN_MS);
    };
    quiet();
    return () => {
      clearTimeout(timer);
      setLine(null);
    };
  }, [active]);

  return line;
}
