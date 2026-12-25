import { ConflictException, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { AccountService } from '../account/account.service';
import { DbService } from '../db/db.service';
import { sendTimeLocks } from '../db/schema';
import { NotificationsService } from '../notifications/notifications.service';

export const HOLD_SECONDS = [300, 480, 900, 1_800, 3_600] as const;
export const LOCK_FROM_USD = [0, 100, 500, 1_000] as const;

/** How long the Consumer has to notice, and undo, a lock being weakened. */
const LOOSEN_AFTER_MS = 24 * 60 * 60 * 1000;

export interface TimeLock {
  /** Sends wait once a day's total reaches this. Zero makes every send wait. */
  fromUsd: number;
  delaySeconds: number;
}

export interface TimeLockState {
  lock: TimeLock | null;
  /** A weaker setting on its way in. A null `lock` means turning it off. */
  pending: { lock: TimeLock | null; at: string } | null;
}

/** "5 minutes", "1 hour", rounded up so it never promises less than the wait. */
export function waitPhrase(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  const [count, unit] =
    minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, 'minute'];
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

type LockRow = typeof sendTimeLocks.$inferSelect;
type Executor = Pick<DbService['client'], 'select'>;

function lockOf(
  fromUsd: number | null,
  delaySeconds: number | null,
): TimeLock | null {
  return fromUsd === null || delaySeconds === null
    ? null
    : { fromUsd, delaySeconds };
}

function stateOf(row: LockRow | undefined, now: Date): TimeLockState {
  if (!row) return { lock: null, pending: null };
  const next = lockOf(row.pendingFromUsd, row.pendingDelaySeconds);
  if (row.pendingAt && row.pendingAt <= now)
    return { lock: next, pending: null };
  return {
    lock: lockOf(row.fromUsd, row.delaySeconds),
    pending: row.pendingAt
      ? { lock: next, at: row.pendingAt.toISOString() }
      : null,
  };
}

export async function activeTimeLock(
  db: Executor,
  userId: string,
): Promise<TimeLock | null> {
  const [row] = await db
    .select()
    .from(sendTimeLocks)
    .where(eq(sendTimeLocks.userId, userId));
  return stateOf(row, new Date()).lock;
}

/** Whether `next` protects at least as much as `current` in every respect. */
export function isAsStrict(
  next: TimeLock | null,
  current: TimeLock | null,
): boolean {
  if (!current) return true;
  if (!next) return false;
  return (
    next.fromUsd <= current.fromUsd && next.delaySeconds >= current.delaySeconds
  );
}

/**
 * The Consumer's own time lock on sends.
 *
 * Tightening it is immediate and loosening it takes a day, because whoever is
 * holding an unlocked phone can reach the setting as easily as the Send
 * button. Prydd enforces this when it is asked to broadcast; the chain does
 * not know about it.
 */
@Injectable()
export class TimeLockService {
  constructor(
    private readonly db: DbService,
    private readonly notifications: NotificationsService,
    private readonly accounts: AccountService,
  ) {}

  async get(userId: string): Promise<TimeLockState> {
    const [row] = await this.db.client
      .select()
      .from(sendTimeLocks)
      .where(eq(sendTimeLocks.userId, userId));
    return stateOf(row, new Date());
  }

  async set(userId: string, next: TimeLock | null): Promise<TimeLockState> {
    // Without one, sends leave the login wallet directly and cannot be held.
    if (next && !(await this.accounts.findByUserId(userId))) {
      throw new ConflictException({
        code: 'ACCOUNT_REQUIRED',
        message: 'Finish setting up your Account first.',
      });
    }
    const now = new Date();
    const { state, loosened } = await this.db.client.transaction(async (tx) => {
      await tx.insert(sendTimeLocks).values({ userId }).onConflictDoNothing();
      const [row] = await tx
        .select()
        .from(sendTimeLocks)
        .where(eq(sendTimeLocks.userId, userId))
        .for('update');
      const current = stateOf(row, now);
      const immediate = isAsStrict(next, current.lock);
      const kept = immediate ? next : current.lock;
      // Asking again for what is already on its way must not restart the wait.
      if (
        !immediate &&
        current.pending &&
        isAsStrict(current.pending.lock, next) &&
        isAsStrict(next, current.pending.lock)
      ) {
        return { state: current, loosened: false };
      }
      const [written] = await tx
        .update(sendTimeLocks)
        .set({
          fromUsd: kept?.fromUsd ?? null,
          delaySeconds: kept?.delaySeconds ?? null,
          pendingAt: immediate
            ? null
            : new Date(now.getTime() + LOOSEN_AFTER_MS),
          pendingFromUsd: immediate ? null : (next?.fromUsd ?? null),
          pendingDelaySeconds: immediate ? null : (next?.delaySeconds ?? null),
          updatedAt: now,
        })
        .where(eq(sendTimeLocks.userId, userId))
        .returning();
      return { state: stateOf(written, now), loosened: !immediate };
    });
    if (loosened) {
      await this.notifications.notifySecurityAlert(userId, {
        title: next
          ? 'Your time lock gets weaker in 24 hours'
          : 'Your time lock turns off in 24 hours',
        body: 'If this was not you, open Settings, then Time lock, and keep it on.',
      });
    }
    return state;
  }

  /** Drops a weaker setting that has not taken effect yet. */
  async keep(userId: string): Promise<TimeLockState> {
    const { lock } = await this.get(userId);
    return this.set(userId, lock);
  }
}
