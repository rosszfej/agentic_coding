import { inArray } from "drizzle-orm";
import { DEFAULT_SETTINGS, GlobalSettings } from "@ac2/shared";
import type { Db } from "../db/client.js";
import { settings } from "../db/schema.js";

type SettingsKey = keyof GlobalSettings;
const KEYS = Object.keys(DEFAULT_SETTINGS) as SettingsKey[];

/**
 * Global settings: one row per top-level key, missing keys fall back to defaults.
 * The merged object is always validated, so a bad row can never leak out.
 */
export class SettingsService {
  constructor(private readonly db: Db) {}

  get(): GlobalSettings {
    const rows = this.db.select().from(settings).where(inArray(settings.key, KEYS)).all();
    const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const row of rows) merged[row.key] = row.valueJson;
    const parsed = GlobalSettings.safeParse(merged);
    // A stored value that no longer matches the schema (e.g. after an upgrade) falls back to defaults.
    return parsed.success ? parsed.data : this.repair(merged);
  }

  update(patch: Partial<GlobalSettings>): GlobalSettings {
    const next = GlobalSettings.parse({ ...this.get(), ...patch });
    const changedKeys = (Object.keys(patch) as SettingsKey[]).filter((k) => KEYS.includes(k));
    this.db.transaction((tx) => {
      for (const key of changedKeys) {
        tx.insert(settings)
          .values({ key, valueJson: next[key] })
          .onConflictDoUpdate({ target: settings.key, set: { valueJson: next[key] } })
          .run();
      }
    });
    return next;
  }

  private repair(merged: Record<string, unknown>): GlobalSettings {
    const out: Record<string, unknown> = {};
    for (const key of KEYS) {
      const field = GlobalSettings.shape[key].safeParse(merged[key]);
      out[key] = field.success ? field.data : DEFAULT_SETTINGS[key];
    }
    return GlobalSettings.parse(out);
  }
}
