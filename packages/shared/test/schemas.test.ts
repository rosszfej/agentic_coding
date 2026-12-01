import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, GlobalSettings, Report, SettingsUpdate } from "../src/index.js";

describe("shared schemas", () => {
  it("default settings satisfy their own schema", () => {
    expect(GlobalSettings.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
  });

  it("accepts a tester report and rejects an unknown status", () => {
    const report = {
      status: "done",
      summary: "2 failures",
      artifacts: ["docs/reports/test-run-1.md"],
      results: {
        passed: 10,
        failed: 2,
        skipped: 0,
        bugs: [{ id: "BUG-1", severity: "major", title: "t", steps: "s", expected: "e", actual: "a" }],
      },
    };
    expect(Report.parse(report)).toEqual(report);
    expect(Report.safeParse({ ...report, status: "ok" }).success).toBe(false);
  });

  it("settings update distinguishes clearing (null) from leaving a secret unchanged", () => {
    expect(SettingsUpdate.parse({ secrets: { anthropicApiKey: null } })).toEqual({ secrets: { anthropicApiKey: null } });
    expect(SettingsUpdate.safeParse({ secrets: { anthropicApiKey: "   " } }).success).toBe(false);
  });
});
