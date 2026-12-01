import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { SECRET_KEYS, type SecretKey, type SecretStatus } from "@ac2/shared";

const SecretsFile = z.object(
  Object.fromEntries(SECRET_KEYS.map((k) => [k, z.string().optional()])) as Record<
    SecretKey,
    z.ZodOptional<z.ZodString>
  >,
);
type SecretsFile = z.infer<typeof SecretsFile>;

/**
 * Credentials live in `secrets.json` (mode 0600), never in SQLite (SPEC §8, §12).
 * Values only leave this class through `get()` (for building a run env) or masked via `status()`.
 */
export class SecretStore {
  constructor(private readonly path: string) {}

  get(key: SecretKey): string | undefined {
    return this.read()[key];
  }

  status(key: SecretKey): SecretStatus {
    const value = this.get(key);
    return value ? { set: true, masked: maskSecret(value) } : { set: false, masked: null };
  }

  /** `undefined` leaves a key unchanged, `null` removes it. */
  update(changes: Partial<Record<SecretKey, string | null | undefined>>): void {
    const next: SecretsFile = { ...this.read() };
    let changed = false;
    for (const key of SECRET_KEYS) {
      const v = changes[key];
      if (v === undefined) continue;
      if (v === null) delete next[key];
      else next[key] = v;
      changed = true;
    }
    if (changed) this.write(next);
  }

  private read(): SecretsFile {
    if (!existsSync(this.path)) return {};
    const parsed = SecretsFile.safeParse(JSON.parse(readFileSync(this.path, "utf8")));
    if (!parsed.success) throw new Error(`secrets file is malformed: ${this.path}`);
    return parsed.data;
  }

  /** Atomic write: temp file created with 0600, then renamed over the target. */
  private write(data: SecretsFile): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.path);
  }
}

/** Shows enough to recognise a credential, never enough to use it. */
export function maskSecret(value: string): string {
  if (value.length <= 12) return "••••";
  const prefixLen = value.startsWith("sk-ant-") ? 7 : 3;
  return `${value.slice(0, prefixLen)}…${value.slice(-4)}`;
}
