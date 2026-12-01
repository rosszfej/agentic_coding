import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import type { Approval, GateId } from "@ac2/shared";
import type { Db } from "../db/client.js";
import { approvals } from "../db/schema.js";
import type { EventBus } from "../events/eventBus.js";
import { HttpError } from "../http/errors.js";
import type { ProjectService } from "../projects/projectService.js";

export type ApprovalOutcome = { approved: true; auto: true } | { approved: boolean; feedback: string | null; approvalId: string };

/** Called when an approval is resolved but nobody is waiting (e.g. after a server restart). */
export type OrphanResolutionHandler = (approval: Approval) => void;

/**
 * Gates (SPEC §5.2, §4.2 `request_approval`). Disabled gates approve immediately.
 * Enabled gates persist a pending approval and block the caller until the user decides.
 * Pending approvals survive a restart (DB); resolving one then notifies `onOrphan`.
 */
export class GateManager {
  private readonly waiters = new Map<string, (outcome: ApprovalOutcome) => void>();
  onOrphan: OrphanResolutionHandler = () => undefined;

  constructor(
    private readonly db: Db,
    private readonly projects: ProjectService,
    private readonly events: EventBus,
  ) {}

  async request(projectId: string, gate: GateId, summary: string, files: string[] = []): Promise<ApprovalOutcome> {
    const project = this.projects.getRow(projectId);
    if (!project.gatesJson[gate]) return { approved: true, auto: true };

    const id = randomUUID();
    this.db.insert(approvals).values({ id, projectId, gate, summary, filesJson: files }).run();
    const outcome = new Promise<ApprovalOutcome>((resolve) => this.waiters.set(id, resolve));
    this.events.publish("approval.requested", projectId, this.get(id));
    return outcome;
  }

  resolve(projectId: string, approvalId: string, approved: boolean, feedback?: string): Approval {
    const row = this.db
      .select()
      .from(approvals)
      .where(and(eq(approvals.id, approvalId), eq(approvals.projectId, projectId)))
      .get();
    if (!row) throw new HttpError(404, "approval_not_found", `Approval ${approvalId} not found`);
    if (row.status !== "pending") throw new HttpError(409, "approval_resolved", "This approval was already resolved");

    this.db
      .update(approvals)
      .set({
        status: approved ? "approved" : "changes_requested",
        feedback: feedback?.trim() || null,
        resolvedAt: new Date().toISOString(),
      })
      .where(eq(approvals.id, approvalId))
      .run();
    const approval = this.get(approvalId);
    this.events.publish("approval.resolved", projectId, approval);

    const waiter = this.waiters.get(approvalId);
    this.waiters.delete(approvalId);
    if (waiter) waiter({ approved, feedback: approval.feedback, approvalId });
    else this.onOrphan(approval);
    return approval;
  }

  /** Stop all: every pending approval of the project is closed as "changes requested: stopped". */
  cancelPending(projectId: string, reason: string): number {
    const pending = this.list(projectId).filter((a) => a.status === "pending");
    for (const a of pending) {
      this.db
        .update(approvals)
        .set({ status: "changes_requested", feedback: reason, resolvedAt: new Date().toISOString() })
        .where(eq(approvals.id, a.id))
        .run();
      this.events.publish("approval.resolved", projectId, this.get(a.id));
      const waiter = this.waiters.get(a.id);
      this.waiters.delete(a.id);
      waiter?.({ approved: false, feedback: reason, approvalId: a.id });
    }
    return pending.length;
  }

  list(projectId: string): Approval[] {
    return this.db.select().from(approvals).where(eq(approvals.projectId, projectId)).orderBy(asc(approvals.createdAt)).all().map(toDto);
  }

  get(id: string): Approval {
    const row = this.db.select().from(approvals).where(eq(approvals.id, id)).get();
    if (!row) throw new HttpError(404, "approval_not_found", `Approval ${id} not found`);
    return toDto(row);
  }
}

function toDto(row: typeof approvals.$inferSelect): Approval {
  return {
    id: row.id,
    projectId: row.projectId,
    gate: row.gate,
    summary: row.summary,
    files: row.filesJson ?? [],
    status: row.status,
    feedback: row.feedback,
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt,
  };
}
