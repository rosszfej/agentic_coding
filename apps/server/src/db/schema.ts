/**
 * SQLite schema (SPEC §11). JSON columns are stored as text and typed via `$type`.
 * Timestamps are ISO-8601 strings (UTC).
 */
import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type {
  AgentId,
  ApprovalStatus,
  Gates,
  MessageRole,
  Phase,
  Report,
  RunKind,
  RunStatus,
  SkillKind,
  SkillVersionSource,
  SubAgentId,
  WritePolicy,
} from "@ac2/shared";

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  idea: text("idea").notNull(),
  phase: text("phase").$type<Phase>().notNull().default("idea"),
  gatesJson: text("gates_json", { mode: "json" }).$type<Gates>().notNull(),
  maxFixRounds: integer("max_fix_rounds").notNull(),
  fixRoundsUsed: integer("fix_rounds_used").notNull().default(0),
  orchestratorSessionId: text("orchestrator_session_id"),
  containerId: text("container_id"),
  previewPort: integer("preview_port"),
  createdAt: text("created_at").notNull().default(now),
  updatedAt: text("updated_at").notNull().default(now),
});

export const messages = sqliteTable(
  "messages",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    role: text("role").$type<MessageRole>().notNull(),
    content: text("content").notNull(),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [index("messages_project_idx").on(t.projectId, t.createdAt)],
);

export const skills = sqliteTable("skills", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  kind: text("kind").$type<SkillKind>().notNull(),
  /** Set for role skills only. */
  agent: text("agent").$type<AgentId>(),
  isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull().default(now),
});

export const skillVersions = sqliteTable(
  "skill_versions",
  {
    id: text("id").primaryKey(),
    skillId: text("skill_id")
      .notNull()
      .references(() => skills.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    source: text("source").$type<SkillVersionSource>().notNull(),
    /**
     * Set for a project's own edited copy (SPEC §6.3 per-project override). Such versions are
     * never the global "latest"; the project pins them via project_skill_overrides.
     */
    projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [index("skill_versions_skill_idx").on(t.skillId, t.createdAt)],
);

export const runs = sqliteTable(
  "runs",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    agent: text("agent").$type<SubAgentId>().notNull(),
    kind: text("kind").$type<RunKind>().notNull(),
    task: text("task").notNull(),
    status: text("status").$type<RunStatus>().notNull().default("queued"),
    model: text("model").notNull(),
    skillVersionId: text("skill_version_id").references(() => skillVersions.id),
    reportJson: text("report_json", { mode: "json" }).$type<Report>(),
    commitSha: text("commit_sha"),
    /** When the delegation was made (it may wait in the queue before startedAt). */
    queuedAt: text("queued_at"),
    startedAt: text("started_at"),
    finishedAt: text("finished_at"),
  },
  (t) => [index("runs_project_idx").on(t.projectId), index("runs_status_idx").on(t.status)],
);

export const runEvents = sqliteTable(
  "run_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    payloadJson: text("payload_json", { mode: "json" }).$type<unknown>(),
    ts: text("ts").notNull(),
  },
  (t) => [uniqueIndex("run_events_run_seq_idx").on(t.runId, t.seq)],
);

export const approvals = sqliteTable(
  "approvals",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    gate: text("gate").$type<keyof Gates>().notNull(),
    summary: text("summary").notNull(),
    filesJson: text("files_json", { mode: "json" }).$type<string[]>(),
    status: text("status").$type<ApprovalStatus>().notNull().default("pending"),
    feedback: text("feedback"),
    createdAt: text("created_at").notNull().default(now),
    resolvedAt: text("resolved_at"),
  },
  (t) => [index("approvals_project_idx").on(t.projectId, t.status)],
);

export const projectSkillOverrides = sqliteTable(
  "project_skill_overrides",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    skillId: text("skill_id")
      .notNull()
      .references(() => skills.id, { onDelete: "cascade" }),
    skillVersionId: text("skill_version_id")
      .notNull()
      .references(() => skillVersions.id),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.skillId] })],
);

export const agentSettings = sqliteTable("agent_settings", {
  agent: text("agent").$type<AgentId>().primaryKey(),
  model: text("model").notNull(),
  maxTurns: integer("max_turns").notNull(),
  timeoutS: integer("timeout_s"),
  allowedToolsJson: text("allowed_tools_json", { mode: "json" }).$type<string[]>().notNull(),
  librarySkillsJson: text("library_skills_json", { mode: "json" }).$type<string[]>().notNull(),
  writePolicyJson: text("write_policy_json", { mode: "json" }).$type<WritePolicy | null>(),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  valueJson: text("value_json", { mode: "json" }).$type<unknown>().notNull(),
});
