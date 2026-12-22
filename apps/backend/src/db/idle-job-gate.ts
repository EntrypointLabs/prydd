import { Injectable } from '@nestjs/common';
import { DB_IN_USE_MS, DbService } from './db.service';

/** A job runs at least this often, whatever it last reported. */
const MAX_SKIP_MS = 60 * 60_000;

export interface JobPass {
  /** The pass changed something, which can leave work for the other jobs. */
  acted: boolean;
  /**
   * When work the job already holds next falls due, or null when it holds
   * none. A time at or before now runs it again on its next tick.
   */
  nextDueAt: Date | null;
}

/**
 * Lets a polling job skip its queries while the database is idle and the job
 * has nothing coming due, so it cannot keep a scale-to-zero database awake on
 * its own.
 *
 * A pass is skipped only when all of these hold: the job has run since this
 * process started; its last pass succeeded and reported nothing due; it ran
 * within the hour; and for four minutes nothing outside these jobs has used
 * the database and no job has acted. New work reaches the database through a
 * request, a webhook delivery or another job's pass, and each of those opens
 * that window. The window outlasts any transaction, so a row committed just
 * after a pass looked is still seen by the next one. The hourly run catches a
 * row changed some other way, such as by hand.
 *
 * This holds only for a job that ticks at least once a minute. One that ticks
 * less often can land its first tick after the window has closed, and new work
 * then waits for the hourly run.
 */
@Injectable()
export class IdleJobGate {
  private readonly startedAt = Date.now();
  private lastActedAt = 0;
  private readonly lastPasses = new Map<
    string,
    { startedAt: number; nextDueAt: number | null }
  >();

  constructor(private readonly db: DbService) {}

  async run(job: string, pass: () => Promise<JobPass>): Promise<void> {
    const now = Date.now();
    if (!this.due(job, now)) return;
    try {
      const outcome = await this.db.withoutCountingUse(pass);
      if (outcome.acted) this.lastActedAt = Date.now();
      this.lastPasses.set(job, {
        startedAt: now,
        nextDueAt: outcome.nextDueAt?.getTime() ?? null,
      });
    } catch (err) {
      // A pass can fail after writing, so it counts as acting, and it runs
      // again on its next tick.
      this.lastActedAt = Date.now();
      this.lastPasses.set(job, { startedAt: now, nextDueAt: now });
      throw err;
    }
  }

  private due(job: string, now: number): boolean {
    const last = this.lastPasses.get(job);
    if (!last) return true;
    if (last.nextDueAt !== null && last.nextDueAt <= now) return true;
    if (now - last.startedAt >= MAX_SKIP_MS) return true;
    const busyAt = Math.max(
      this.startedAt,
      this.lastActedAt,
      this.db.lastUsedAt ?? 0,
    );
    return now - busyAt < DB_IN_USE_MS;
  }
}
