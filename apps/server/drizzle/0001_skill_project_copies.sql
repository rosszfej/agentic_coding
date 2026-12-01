-- ON DELETE cascade added by hand: drizzle-kit omits it for SQLite ADD COLUMN. A project's own
-- skill copies must disappear with the project (schema.ts declares the same).
ALTER TABLE `skill_versions` ADD `project_id` text REFERENCES projects(id) ON DELETE cascade;
