import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  ApprovalResolve,
  FixRoundsAdd,
  MessageCreate,
  ProjectCreate,
  ProjectUpdate,
  type Approval,
  type ChatMessage,
  type Project,
  type ProjectLiveStatus,
  type Run,
  type RunEvent,
} from "@ac2/shared";
import type { AppContext } from "../../context.js";
import { parse } from "../errors.js";

const IdParams = z.object({ id: z.string().min(1) });
const RunParams = z.object({ runId: z.string().min(1) });
const ApprovalParams = z.object({ id: z.string().min(1), aid: z.string().min(1) });
const DeleteQuery = z.object({ purge: z.enum(["true", "false"]).optional() });
const EventsQuery = z.object({ after: z.coerce.number().int().min(-1).optional() });

/**
 * Projects, chat, approvals and runs (SPEC §10). Runs are only created by the orchestrator
 * (or the developer CLI); `GET …/messages`, `…/approvals`, `…/status` are additions to §10
 * that let a reloading browser rebuild the whole chat (AC8).
 */
export const projectRoutes =
  (ctx: AppContext): FastifyPluginAsync =>
  async (app) => {
    app.get("/projects", async (): Promise<Project[]> => ctx.projects.list());

    app.post("/projects", async (req, reply): Promise<Project> => {
      const project = await ctx.projects.create(parse(ProjectCreate, req.body));
      // The idea is the first message of the chat: the orchestrator starts working right away.
      ctx.orchestrator.sendUserMessage(project.id, project.idea);
      void reply.status(201);
      return project;
    });

    app.get("/projects/:id", async (req): Promise<Project> => ctx.projects.get(parse(IdParams, req.params).id));

    app.patch("/projects/:id", async (req): Promise<Project> => {
      const { id } = parse(IdParams, req.params);
      const project = ctx.projects.update(id, parse(ProjectUpdate, req.body));
      ctx.events.publish("phase.changed", id, project);
      return project;
    });

    app.delete("/projects/:id", async (req, reply) => {
      const { id } = parse(IdParams, req.params);
      const { purge } = parse(DeleteQuery, req.query);
      ctx.projects.getRow(id); // 404 before touching Docker
      await ctx.orchestrator.stop(id);
      await ctx.runtime.remove(id);
      ctx.projects.delete(id, purge === "true");
      return reply.status(204).send();
    });

    app.post("/projects/:id/stop", async (req) => {
      const { id } = parse(IdParams, req.params);
      ctx.projects.getRow(id);
      const { stoppedRuns } = await ctx.orchestrator.stop(id);
      return { stopped: stoppedRuns };
    });

    app.get("/projects/:id/status", async (req): Promise<ProjectLiveStatus> => {
      const { id } = parse(IdParams, req.params);
      ctx.projects.getRow(id);
      return ctx.orchestrator.liveStatus(id);
    });

    app.get("/projects/:id/messages", async (req): Promise<ChatMessage[]> => {
      const { id } = parse(IdParams, req.params);
      ctx.projects.getRow(id);
      return ctx.messages.list(id);
    });

    app.post("/projects/:id/messages", async (req, reply): Promise<ChatMessage> => {
      const { id } = parse(IdParams, req.params);
      const msg = ctx.orchestrator.sendUserMessage(id, parse(MessageCreate, req.body).text);
      void reply.status(202);
      return msg;
    });

    app.get("/projects/:id/approvals", async (req): Promise<Approval[]> => {
      const { id } = parse(IdParams, req.params);
      ctx.projects.getRow(id);
      return ctx.gates.list(id);
    });

    app.post("/projects/:id/approvals/:aid", async (req): Promise<Approval> => {
      const { id, aid } = parse(ApprovalParams, req.params);
      const body = parse(ApprovalResolve, req.body);
      return ctx.gates.resolve(id, aid, body.approved, body.feedback);
    });

    app.post("/projects/:id/fix-rounds", async (req): Promise<Project> => {
      const { id } = parse(IdParams, req.params);
      const project = ctx.projects.addFixRounds(id, parse(FixRoundsAdd, req.body).add);
      ctx.events.publish("phase.changed", id, project);
      return project;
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
