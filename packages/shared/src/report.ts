import { z } from "zod";

/** Structured report every sub-agent returns at the end of a run (SPEC §5.4). */
export const Bug = z.object({
  id: z.string(),
  testId: z.string().optional(),
  severity: z.enum(["blocker", "major", "minor"]),
  title: z.string(),
  steps: z.string(),
  expected: z.string(),
  actual: z.string(),
});
export type Bug = z.infer<typeof Bug>;

export const TestResults = z.object({
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  bugs: z.array(Bug),
});
export type TestResults = z.infer<typeof TestResults>;

export const Report = z.object({
  status: z.enum(["done", "blocked", "failed"]),
  summary: z.string().min(1),
  artifacts: z.array(z.string()),
  questions: z.array(z.string()).optional(),
  next: z.string().optional(),
  /** Set by the runner, never by the agent: paths reverted by the post-run policy check. */
  policyViolations: z.array(z.string()).optional(),
  requirements: z.object({ total: z.number().int(), ids: z.array(z.string()) }).optional(),
  tests: z
    .object({ cases: z.number().int(), files: z.array(z.string()), red: z.boolean() })
    .optional(),
  implemented: z.array(z.string()).optional(),
  testRequestChanges: z.array(z.object({ testId: z.string(), reason: z.string() })).optional(),
  results: TestResults.optional(),
});
export type Report = z.infer<typeof Report>;

/** Fence tag the runner looks for in the final assistant message. */
export const REPORT_FENCE = "ac2-report";
