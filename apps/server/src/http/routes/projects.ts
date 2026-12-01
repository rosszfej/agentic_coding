import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { ProjectCreate, ProjectUpdate, type Project, type Run, type RunEvent } from "@ac2/shared";
import type { AppContext } from "../../context.js";
import { parse } from "../errors.js";

const IdParams = z.object({ id: z.string().min(1) });
const RunParams = z.object({ runId: z.string().min(1) });
const DeleteQuery = z.object({ purge: z.enum(["true", "false"]).optional() });
const EventsQuery = z.object({ after: z.coerce.number().int().min(-1).optional() });

/** Projects and runs (SPEC §10). Creating runs is the orchestrator's job (M3); M2 uses the CLI. */
export const projectRoutes =
  (ctx: AppContext): FastifyPluginAsync =>
  async (app) => {
    app.get("/projects", async (): Promise<Project[]> => ctx.projects.list());

    app.post("/projects", async (req, reply): Promise<Project> => {
      const project = await ctx.projects.create(parse(ProjectCreate, req.body));
      void reply.status(201);
      return project;
    });

    app.get("/projects/:id", async (req): Promise<Project> => ctx.projects.get(parse(IdParams, req.params).id));

    app.patch("/projects/:id", async (req): Promise<Project> =>
      ctx.projects.update(parse(IdParams, req.params).id, parse(ProjectUpdate, req.body)),
    );

    app.delete("/projects/:id", async (req, reply) => {
      const { id } = parse(IdParams, req.params);
      const { purge } = parse(DeleteQuery, req.query);
      ctx.projects.getRow(id); // 404 before touching Docker
      await ctx.runs.stopProject(id);
      await ctx.runtime.remove(id);
      ctx.projects.delete(id, purge === "true");
      return reply.status(204).send();
    });

    app.post("/projects/:id/stop", async (req) => {
      const { id } = parse(IdParams, req.params);
      ctx.projects.getRow(id);
      return { stopped: await ctx.runs.stopProject(id) };
    });

    app.get("/projects/:id/runs", async (req): Promise<Run[]> => {
      const { id } = parse(IdParams, req.params);
      ctx.projects.getRow(id);
      return ctx.runs.list(id);
    });

    app.get("/runs/:runId/events", async (req): Promise<RunEvent[]> => {
      const { runId } = parse(RunParams, req.params);
      return ctx.runs.events(runId, parse(EventsQuery, req.query).after);
    });
  };
