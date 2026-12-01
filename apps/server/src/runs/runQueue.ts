/** Raised when a queued run is cancelled (Stop) before it got a slot. */
export class QueueCancelledError extends Error {
  constructor() {
    super("cancelled while queued");
    this.name = "QueueCancelledError";
  }
}

interface Waiter {
  projectId: string;
  grant: () => void;
  cancel: () => void;
}

export interface RunLimits {
  /** maxConcurrentRuns: across all projects. */
  global: number;
  /** maxParallelAgents: per project. */
  perProject: number;
}

/**
 * Concurrency gate for sub-agent runs (SPEC §4.5). Waiters are served in FIFO order; a waiter
 * whose project is at its own cap does not block waiters of other projects behind it.
 * Limits are read on every decision, so a settings change applies to the next free slot.
 */
export class RunQueue {
  private readonly perProject = new Map<string, number>();
  private total = 0;
  private readonly waiting: Waiter[] = [];

  constructor(private readonly limits: () => RunLimits) {}

  /** Resolves with a release function once a slot is free; rejects if `signal` aborts first. */
  acquire(projectId: string, signal?: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new QueueCancelledError());
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        this.total--;
        this.perProject.set(projectId, (this.perProject.get(projectId) ?? 1) - 1);
        this.pump();
      };
      const waiter: Waiter = {
        projectId,
        grant: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve(release);
        },
        cancel: () => reject(new QueueCancelledError()),
      };
      const onAbort = () => {
        const i = this.waiting.indexOf(waiter);
        if (i !== -1) {
          this.waiting.splice(i, 1);
          waiter.cancel();
        }
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(waiter);
      this.pump();
    });
  }

  /** Runs waiting for a slot (for the status of a project or all). */
  queued(projectId?: string): number {
    return this.waiting.filter((w) => !projectId || w.projectId === projectId).length;
  }

  private pump(): void {
    const { global, perProject } = this.limits();
    for (let i = 0; i < this.waiting.length && this.total < global; ) {
      const w = this.waiting[i]!;
      if ((this.perProject.get(w.projectId) ?? 0) >= perProject) {
        i++;
        continue;
      }
      this.waiting.splice(i, 1);
      this.total++;
      this.perProject.set(w.projectId, (this.perProject.get(w.projectId) ?? 0) + 1);
      w.grant();
    }
  }
}
