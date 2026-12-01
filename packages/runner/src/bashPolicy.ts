/**
 * Bash deny list (SPEC §5.3). This is a guard rail against obviously destructive or
 * out-of-scope commands, not a sandbox: the container boundary is the real isolation,
 * and post-run verification (git diff vs. write policy) catches writes made via Bash.
 */
const RULES: { pattern: RegExp; reason: string }[] = [
  { pattern: /\bgit\b[^;&|\n]*\bpush\b/, reason: "git push is not allowed (ac2 never pushes)" },
  { pattern: /\bgit\b[^;&|\n]*\breset\b[^;&|\n]*--hard\b/, reason: "git reset --hard is not allowed" },
  { pattern: /\bgit\b[^;&|\n]*\bcommit\b/, reason: "do not commit; ac2 commits after the run" },
  {
    pattern: /\brm\b(?=[^;&|\n]*\s-[a-zA-Z]*[rR])[^;&|\n]*\s(\/|\/\*|~|\/workspace\/?|\.\/?)(\s|$|;|&|\|)/,
    reason: "recursive rm of /, ~, the workspace or its root is not allowed",
  },
  { pattern: /\brm\b(?=[^;&|\n]*\s-[a-zA-Z]*[rR])[^;&|\n]*(^|\s|\/)\.git(\/|\s|$)/, reason: "deleting .git is not allowed" },
  { pattern: /\b(curl|wget)\b[^\n]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/, reason: "piping a download into a shell is not allowed" },
];

/** Returns the denial reason, or null if the command may run. */
export function checkBashCommand(command: string): string | null {
  for (const rule of RULES) if (rule.pattern.test(command)) return rule.reason;
  return null;
}
