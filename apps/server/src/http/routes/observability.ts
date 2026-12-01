import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  TestResults,
  type FileContent,
  type FileList,
  type GitCommit,
  type GitCommitDetail,
  type GitFileDiff,
  type PreviewStatus,
  type Traceability,
} from "@ac2/shared";
import type { AppContext } from "../../context.js";
import { buildTraceability, latestReportPath } from "../../docs/traceability.js";
import { HttpError, parse } from "../errors.js";

const IdParams = z.object({ id: z.string().min(1) });
const PathQuery = z.object({ path: z.string().optional() });
const FileQuery = z.object({ path: z.string().min(1) });
const CommitParams = z.object({ id: z.string().min(1), sha: z.string().min(1) });
const DiffQuery = z.object({ commit: z.string().min(1), path: z.string().min(1) });
const MAX_VIEW_BYTES = 1024 * 1024;

/** Files, git, docs/traceability and preview of a project (SPEC §9.1 centre tabs, §10). */
export const observabilityRoutes =
  (ctx: AppContext): FastifyPluginAsync =>
  async (app) => {
    const target = (id: string) => {
      const row = ctx.projects.getRow(id);
      return { projectId: id, dir: ctx.projects.dirOf(row) };
    };

    app.get("/projects/:id/files", async (req): Promise<FileList> => {
      const { dir } = target(parse(IdParams, req.params).id);
      return ctx.files.list(dir, parse(PathQuery, req.query).path);
    });

    app.get("/projects/:id/file", async (req): Promise<FileContent> => {
      const { dir } = target(parse(IdParams, req.params).id);
      return ctx.files.read(dir, parse(FileQuery, req.query).path, MAX_VIEW_BYTES);
    });

    app.get("/projects/:id/git/log", async (req): Promise<GitCommit[]> => ctx.git.log(target(parse(IdParams, req.params).id)));

    app.get("/projects/:id/git/commits/:sha", async (req): Promise<GitCommitDetail> => {
      const { id, sha } = parse(CommitParams, req.params);
      return ctx.git.commit(target(id), sha);
    });

    app.get("/projects/:id/git/diff", async (req): Promise<GitFileDiff> => {
      const { commit, path } = parse(DiffQuery, req.query);
      return ctx.git.fileDiff(target(parse(IdParams, req.params).id), commit, path);
    });

    app.get("/projects/:id/traceability", async (req): Promise<Traceability> => {
      const { dir } = target(parse(IdParams, req.params).id);
      const readOrNull = (path: string) =>
        ctx.files.read(dir, path, MAX_VIEW_BYTES).then(
          (f) => f.content,
          (err: unknown) => {
            if (err instanceof HttpError && err.statusCode === 404) return null;
            throw err;
          },
        );
      const reports = await ctx.files.list(dir, "docs/reports").then(
        (l) => l.entries.map((e) => e.path),
        () => [] as string[],
      );
      const latestPath = latestReportPath(reports);
      const latestJson = latestPath ? await readOrNull(latestPath) : null;
      const parsed = latestJson ? TestResults.safeParse(safeJson(latestJson)) : null;
      return buildTraceability(
        await readOrNull("docs/SPEC.md"),
        await readOrNull("docs/TEST_PLAN.md"),
        parsed?.success && latestPath
          ? { path: latestPath, failed: parsed.data.failed, bugs: parsed.data.bugs, ...(parsed.data.tests ? { tests: parsed.data.tests } : {}) }
          : null,
      );
    });

    app.get("/projects/:id/preview", async (req): Promise<PreviewStatus> => ctx.preview.status(target(parse(IdParams, req.params).id)));
    app.post("/projects/:id/preview/start", async (req): Promise<PreviewStatus> => ctx.preview.start(target(parse(IdParams, req.params).id)));
    app.post("/projects/:id/preview/stop", async (req): Promise<PreviewStatus> => ctx.preview.stop(target(parse(IdParams, req.params).id)));
  };

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
