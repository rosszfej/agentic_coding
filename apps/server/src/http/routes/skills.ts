import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  AgentId,
  AgentSettingsUpdate,
  SkillContent,
  SkillImportRequest,
  SkillOverrideSet,
  SkillRestore,
  type AgentSettings,
  type SkillDetail,
  type SkillImportResult,
  type SkillOverride,
  type SkillSummary,
} from "@ac2/shared";
import type { AppContext } from "../../context.js";
import { parse } from "../errors.js";

const NameParams = z.object({ name: z.string().min(1) });
const AgentParams = z.object({ agent: AgentId });
const ProjectSkillParams = z.object({ id: z.string().min(1), name: z.string().min(1) });
const IdParams = z.object({ id: z.string().min(1) });
/** ~5 MB zip, base64-encoded. */
const IMPORT_BODY_LIMIT = 8 * 1024 * 1024;

/** Skills, agents and per-project skill overrides (SPEC §6, §10). */
export const skillRoutes =
  (ctx: AppContext): FastifyPluginAsync =>
  async (app) => {
    app.get("/skills", async (): Promise<SkillSummary[]> => ctx.skillStore.list());

    app.post("/skills", async (req, reply): Promise<SkillDetail> => {
      const skill = ctx.skillStore.create(parse(SkillContent, req.body).content);
      void reply.status(201);
      return skill;
    });

    // Registered before /skills/:name so "export" is not taken for a skill name.
    app.get("/skills/export", async (_req, reply) => {
      const zip = ctx.skillStore.exportZip();
      return reply
        .header("content-type", "application/zip")
        .header("content-disposition", `attachment; filename="ac2-skills-${new Date().toISOString().slice(0, 10)}.zip"`)
        .send(Buffer.from(zip));
    });

    app.post("/skills/import", { bodyLimit: IMPORT_BODY_LIMIT }, async (req): Promise<SkillImportResult> => {
      const { zipBase64 } = parse(SkillImportRequest, req.body);
      return ctx.skillStore.importZip(new Uint8Array(Buffer.from(zipBase64, "base64")));
    });

    app.get("/skills/:name", async (req): Promise<SkillDetail> => ctx.skillStore.get(parse(NameParams, req.params).name));

    app.put("/skills/:name", async (req): Promise<SkillDetail> =>
      ctx.skillStore.save(parse(NameParams, req.params).name, parse(SkillContent, req.body).content),
    );

    app.get("/skills/:name/versions", async (req) => ctx.skillStore.get(parse(NameParams, req.params).name).versions);

    app.post("/skills/:name/restore", async (req): Promise<SkillDetail> =>
      ctx.skillStore.restore(parse(NameParams, req.params).name, parse(SkillRestore, req.body).versionId),
    );

    app.post("/skills/:name/reset", async (req): Promise<SkillDetail> => ctx.skillStore.reset(parse(NameParams, req.params).name));

    /* ---------- agents ---------- */

    app.get("/agents", async (): Promise<AgentSettings[]> => ctx.agents.list());

    app.put("/agents/:agent", async (req): Promise<AgentSettings> =>
      ctx.agents.update(parse(AgentParams, req.params).agent, parse(AgentSettingsUpdate, req.body)),
    );

    /* ---------- per-project overrides ---------- */

    app.get("/projects/:id/skills", async (req): Promise<SkillOverride[]> => {
      const { id } = parse(IdParams, req.params);
      ctx.projects.getRow(id);
      return ctx.skillStore.overrides(id);
    });

    app.put("/projects/:id/skills/:name", async (req): Promise<SkillOverride> => {
      const { id, name } = parse(ProjectSkillParams, req.params);
      ctx.projects.getRow(id);
      const body = parse(SkillOverrideSet, req.body);
      return "versionId" in body ? ctx.skillStore.pin(id, name, body.versionId) : ctx.skillStore.saveProjectCopy(id, name, body.content);
    });

    app.delete("/projects/:id/skills/:name", async (req): Promise<SkillOverride> => {
      const { id, name } = parse(ProjectSkillParams, req.params);
      ctx.projects.getRow(id);
      return ctx.skillStore.clearOverride(id, name);
    });
  };
