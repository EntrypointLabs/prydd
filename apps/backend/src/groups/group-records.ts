import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  notInArray,
  not,
  or,
  sql,
} from 'drizzle-orm';
import { DbService } from '../db/db.service';
import {
  groupLeaves,
  groupMembers,
  groupPayments,
  groups,
  smartAccounts,
  transfers,
} from '../db/schema';
import type {
  GroupKind,
  GroupLeaveStatus,
  GroupPaymentRoute,
  GroupPaymentStatus,
  GroupStatus,
} from './groups';

export const GROUP_RECORDS = Symbol('GroupRecords');

export interface Group {
  id: string;
  name: string;
  kind: GroupKind;
  art: string;
  settingsSeed: bigint;
  settingsAddress: string;
  vaultAddress: string;
  createdBy: string;
  /**
   * How many members the group was made with. It fixes the policy addresses,
   * so it stays the same when members leave.
   */
  seats: number;
  dailyLimitRaw: bigint;
  status: GroupStatus;
  createdAt: Date;
  activatedAt: Date | null;
  closedAt: Date | null;
}

export interface GroupMember {
  groupId: string;
  userId: string;
  signer: string;
  position: number;
  joinedAt: Date;
  leftAt: Date | null;
}

/** A leave costs rent once per index, however often it is tried there. */
export interface LeaveRequest {
  groupId: string;
  userId: string;
  transactionIndex: bigint;
}

export interface GroupLeave {
  id: string;
  groupId: string;
  userId: string;
  transactionIndex: bigint;
  status: GroupLeaveStatus;
  confirmedBy: string | null;
  requestedAt: Date;
  confirmedAt: Date | null;
  decidedAt: Date | null;
}

export interface GroupPayment {
  id: string;
  groupId: string;
  proposedBy: string;
  route: GroupPaymentRoute;
  transactionIndex: bigint | null;
  amountRaw: bigint;
  destination: string;
  destinationTokenAccount: string;
  recipientLabel: string;
  note: string | null;
  status: GroupPaymentStatus;
  decidedBy: string | null;
  signature: string | null;
  createdAt: Date;
  decidedAt: Date | null;
}

export type NewGroup = Omit<
  Group,
  'id' | 'status' | 'createdAt' | 'activatedAt' | 'closedAt'
>;
export type NewGroupMember = Pick<
  GroupMember,
  'userId' | 'signer' | 'position'
>;
export type NewGroupPayment = Omit<
  GroupPayment,
  'id' | 'createdAt' | 'decidedBy' | 'decidedAt'
> & { decidedAt: Date | null };

export interface GroupOutcome {
  status: Exclude<GroupPaymentStatus, 'waiting'>;
  decidedBy: string | null;
  /** Left as it was when omitted. */
  signature?: string;
  at: Date;
}

/** Money that left a group or reached it. */
export interface GroupMovement {
  groupId: string;
  direction: 'in' | 'out';
  amountRaw: bigint;
  /** Who paid in, or who was paid. */
  counterparty: string;
  at: Date;
}

export interface GroupMovements {
  movements: GroupMovement[];
  /**
   * Null when `movements` holds every one. Otherwise a limit cut a list
   * short, so only what happened after this time is all there.
   */
  completeAfter: Date | null;
}

export interface GroupRecords {
  /** Runs `fn` with every other group creation by this Consumer held back. */
  oneAtATime<T>(userId: string, fn: () => Promise<T>): Promise<T>;
  /**
   * How many groups someone else started each of these Consumers has taken
   * part in. Only being added to one does not count. Absent means none.
   */
  joinedCounts(userIds: string[]): Promise<Map<string, number>>;
  /** How many open groups this Consumer started and is in, set up or not. */
  startedCount(userId: string): Promise<number>;
  /** Every group this Consumer started since then, closed ones included. */
  startedSince(userId: string, since: Date): Promise<number>;
  create(group: NewGroup, members: NewGroupMember[]): Promise<Group>;
  /**
   * The open groups this Consumer is still in, oldest first. Of those others
   * added them to and they have not taken part in, only the newest, so nobody
   * can bury their own.
   */
  forUser(userId: string): Promise<Group[]>;
  /** The vaults that have to be empty before this Consumer can delete. */
  vaultsToEmpty(userId: string): Promise<string[]>;
  find(groupId: string): Promise<Group | null>;
  /** Those still in the group, in policy order, the creator first. */
  members(groupId: string): Promise<GroupMember[]>;
  /** Per group, how many are still in it. */
  memberCounts(groupIds: string[]): Promise<Map<string, number>>;
  activate(groupId: string, at: Date): Promise<void>;
  /** Per group, the waiting payments someone other than `userId` asked for. */
  waitingCounts(
    groupIds: string[],
    userId: string,
  ): Promise<Map<string, number>>;
  /** Oldest first. */
  waiting(groupId: string): Promise<GroupPayment[]>;
  /** Newest first. */
  recent(groupId: string, limit: number): Promise<GroupPayment[]>;
  findPayment(groupId: string, paymentId: string): Promise<GroupPayment | null>;
  /** The existing row when one with the same signature was already written. */
  insertPayment(payment: NewGroupPayment): Promise<GroupPayment>;
  /**
   * False when the payment was no longer waiting. One that turns out to have
   * been sent is recorded as sent even if it had been written off.
   */
  decide(paymentId: string, outcome: GroupOutcome): Promise<boolean>;
  /** The leaves still waiting, at most one per group. */
  openLeaves(groupIds: string[]): Promise<GroupLeave[]>;
  /**
   * Leaves asked for since then that have not taken effect, without this one's
   * own earlier tries.
   */
  leavesAskedSince(
    leave: LeaveRequest,
    since: Date,
  ): Promise<{ group: number; user: number }>;
  /**
   * Counts a leave before it is signed, so many at once cannot pass the limit
   * together. False when the limit is reached.
   */
  reserveLeave(
    leave: LeaveRequest,
    at: Date,
    allowed: { perGroup: number; perUser: number; hours: number },
  ): Promise<boolean>;
  /** The existing row when this leave was already written. */
  insertLeave(
    leave: LeaveRequest & { requestedAt: Date },
  ): Promise<GroupLeave | null>;
  confirmLeave(leaveId: string, by: string | null, at: Date): Promise<void>;
  /**
   * The leave took effect: the member is out. The payments it voided are left
   * to be read from the chain, since one of them may have been sent first.
   */
  finishLeave(leave: GroupLeave, at: Date): Promise<void>;
  voidLeave(leaveId: string, at: Date): Promise<void>;
  /**
   * Ends the group for everyone in it. The payments it cancelled, which leave
   * out the ones whose outcome is `unclear`.
   */
  close(groupId: string, at: Date, unclear?: string[]): Promise<GroupPayment[]>;
  /** The latest groups this Consumer took part in that closed before then. */
  closedBefore(
    userId: string,
    before: Date,
  ): Promise<Pick<Group, 'id' | 'vaultAddress'>[]>;
  /** Opens a closed group again for everyone who was in it. */
  reopen(groupId: string): Promise<void>;
  /**
   * The latest `limit` payments sent from these groups, the latest `limit`
   * transfers of `mint` into them, and the latest `limit` payments other
   * groups sent them, newest first. A transfer in is known only when a Prydd
   * Account sent it, from that Account's own record.
   */
  movements(
    groups: Pick<Group, 'id' | 'vaultAddress'>[],
    mint: string,
    limit: number,
  ): Promise<GroupMovements>;
}

const MAX_NEW_GROUPS_SHOWN = 30;
const MAX_CLOSED_GROUPS_READ = 30;

/**
 * Whether a member has made a group theirs: started it, put money in, asked
 * for a payment or approved one. Anyone can add anyone to a group, so being
 * in one says nothing about the person added. Declining does not count, or a
 * request nobody wanted would tie them to it. Money in counts only when it was
 * sent through Prydd: a token can let its issuer move it out of anyone's
 * account, and that shows up as a send of theirs too.
 */
const tookPart = sql<boolean>`(
  ${groups.createdBy} = ${groupMembers.userId}
  or exists (
    select 1 from ${groupPayments}
    where ${groupPayments.groupId} = ${groups.id}
      and (
        ${groupPayments.proposedBy} = ${groupMembers.userId}
        or (
          ${groupPayments.decidedBy} = ${groupMembers.userId}
          and ${groupPayments.status} = 'sent'
        )
      )
  )
  or exists (
    select 1 from ${transfers}
    inner join ${smartAccounts} on ${smartAccounts.id} = ${transfers.smartAccountId}
    where ${smartAccounts.userId} = ${groupMembers.userId}
      and ${transfers.toAddress} = ${groups.vaultAddress}
      and ${transfers.direction} = 'SEND'
      and ${transfers.status} <> 'FAILED'
      and ${transfers.intentId} is not null
  )
)`;

const asking = ({ groupId, userId, transactionIndex }: LeaveRequest) =>
  and(
    eq(groupLeaves.groupId, groupId),
    eq(groupLeaves.userId, userId),
    eq(groupLeaves.transactionIndex, transactionIndex),
    eq(groupLeaves.status, 'asked'),
  )!;

@Injectable()
export class DrizzleGroupRecords implements GroupRecords {
  constructor(private readonly db: DbService) {}

  oneAtATime<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    return this.db.withAdvisoryLock(`group-create:${userId}`, fn);
  }

  async startedCount(userId: string) {
    const [row] = await this.db.client
      .select({ n: count() })
      .from(groupMembers)
      .innerJoin(groups, eq(groups.id, groupMembers.groupId))
      .where(
        and(
          eq(groupMembers.userId, userId),
          eq(groups.createdBy, userId),
          isNull(groupMembers.leftAt),
          ne(groups.status, 'closed'),
        ),
      );
    return Number(row.n);
  }

  async joinedCounts(userIds: string[]) {
    if (!userIds.length) return new Map<string, number>();
    const rows = await this.db.client
      .select({ userId: groupMembers.userId, n: count() })
      .from(groupMembers)
      .innerJoin(groups, eq(groups.id, groupMembers.groupId))
      .where(
        and(
          inArray(groupMembers.userId, userIds),
          isNull(groupMembers.leftAt),
          eq(groups.status, 'active'),
          ne(groups.createdBy, groupMembers.userId),
          tookPart,
        ),
      )
      .groupBy(groupMembers.userId);
    return new Map(rows.map((r) => [r.userId, Number(r.n)]));
  }

  async startedSince(userId: string, since: Date) {
    const [row] = await this.db.client
      .select({ n: count() })
      .from(groups)
      .where(and(eq(groups.createdBy, userId), gte(groups.createdAt, since)));
    return Number(row.n);
  }

  async leavesAskedSince(
    { groupId, userId, transactionIndex }: LeaveRequest,
    since: Date,
  ) {
    const rows = await this.db.client
      .select({ groupId: groupLeaves.groupId, userId: groupLeaves.userId })
      .from(groupLeaves)
      .where(
        and(
          or(eq(groupLeaves.groupId, groupId), eq(groupLeaves.userId, userId)),
          ne(groupLeaves.status, 'done'),
          gte(groupLeaves.requestedAt, since),
          not(asking({ groupId, userId, transactionIndex })),
        ),
      );
    return {
      group: rows.filter((r) => r.groupId === groupId).length,
      user: rows.filter((r) => r.userId === userId).length,
    };
  }

  reserveLeave(
    leave: LeaveRequest,
    at: Date,
    allowed: { perGroup: number; perUser: number; hours: number },
  ) {
    return this.db.withTransaction(async () => {
      // Always the member first, so two requests never wait on each other.
      for (const key of [`user:${leave.userId}`, `group:${leave.groupId}`])
        await this.db.client.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`group-leave-${key}`}, 0))`,
        );
      const asked = await this.leavesAskedSince(
        leave,
        new Date(at.getTime() - allowed.hours * 3_600_000),
      );
      if (asked.group >= allowed.perGroup || asked.user >= allowed.perUser)
        return false;
      const again = await this.db.client
        .update(groupLeaves)
        .set({ requestedAt: at })
        .where(asking(leave))
        .returning({ id: groupLeaves.id });
      if (!again.length)
        await this.db.client
          .insert(groupLeaves)
          .values({ ...leave, status: 'asked', requestedAt: at });
      return true;
    });
  }

  create(group: NewGroup, members: NewGroupMember[]) {
    return this.db.withTransaction(async () => {
      const [row] = await this.db.client
        .insert(groups)
        .values({ ...group, status: 'setting-up' })
        .returning();
      await this.db.client
        .insert(groupMembers)
        .values(members.map((m) => ({ ...m, groupId: row.id })));
      return row as Group;
    });
  }

  async forUser(userId: string) {
    const rows = await this.db.client
      .select({ group: groups, tookPart })
      .from(groups)
      .innerJoin(groupMembers, eq(groupMembers.groupId, groups.id))
      .where(
        and(
          eq(groupMembers.userId, userId),
          isNull(groupMembers.leftAt),
          ne(groups.status, 'closed'),
        ),
      )
      .orderBy(asc(groups.createdAt));
    let spare = rows.filter((r) => !r.tookPart).length - MAX_NEW_GROUPS_SHOWN;
    return rows
      .filter((r) => r.tookPart || spare-- <= 0)
      .map((r) => r.group as Group);
  }

  vaultsToEmpty(userId: string) {
    return groupVaultsToEmpty(this.db.client, userId);
  }

  async find(groupId: string) {
    const [row] = await this.db.client
      .select()
      .from(groups)
      .where(eq(groups.id, groupId))
      .limit(1);
    return (row as Group | undefined) ?? null;
  }

  async members(groupId: string) {
    return this.db.client
      .select()
      .from(groupMembers)
      .where(
        and(eq(groupMembers.groupId, groupId), isNull(groupMembers.leftAt)),
      )
      .orderBy(asc(groupMembers.position));
  }

  async memberCounts(groupIds: string[]) {
    if (!groupIds.length) return new Map<string, number>();
    const rows = await this.db.client
      .select({ groupId: groupMembers.groupId, n: count() })
      .from(groupMembers)
      .where(
        and(
          inArray(groupMembers.groupId, groupIds),
          isNull(groupMembers.leftAt),
        ),
      )
      .groupBy(groupMembers.groupId);
    return new Map(rows.map((r) => [r.groupId, Number(r.n)]));
  }

  async activate(groupId: string, at: Date) {
    await this.db.client
      .update(groups)
      .set({ status: 'active', activatedAt: at })
      .where(and(eq(groups.id, groupId), eq(groups.status, 'setting-up')));
  }

  async waitingCounts(groupIds: string[], userId: string) {
    if (!groupIds.length) return new Map<string, number>();
    const rows = await this.db.client
      .select({ groupId: groupPayments.groupId, n: count() })
      .from(groupPayments)
      .where(
        and(
          inArray(groupPayments.groupId, groupIds),
          eq(groupPayments.status, 'waiting'),
          ne(groupPayments.proposedBy, userId),
        ),
      )
      .groupBy(groupPayments.groupId);
    return new Map(rows.map((r) => [r.groupId, Number(r.n)]));
  }

  async waiting(groupId: string) {
    return (await this.db.client
      .select()
      .from(groupPayments)
      .where(
        and(
          eq(groupPayments.groupId, groupId),
          eq(groupPayments.status, 'waiting'),
        ),
      )
      .orderBy(asc(groupPayments.createdAt))) as GroupPayment[];
  }

  async recent(groupId: string, limit: number) {
    return (await this.db.client
      .select()
      .from(groupPayments)
      .where(eq(groupPayments.groupId, groupId))
      .orderBy(desc(groupPayments.createdAt))
      .limit(limit)) as GroupPayment[];
  }

  async findPayment(groupId: string, paymentId: string) {
    const [row] = await this.db.client
      .select()
      .from(groupPayments)
      .where(
        and(
          eq(groupPayments.id, paymentId),
          eq(groupPayments.groupId, groupId),
        ),
      )
      .limit(1);
    return (row as GroupPayment | undefined) ?? null;
  }

  async insertPayment(payment: NewGroupPayment) {
    const [row] = await this.db.client
      .insert(groupPayments)
      .values(payment)
      .onConflictDoNothing({ target: groupPayments.signature })
      .returning();
    if (row) return row as GroupPayment;
    const [existing] = await this.db.client
      .select()
      .from(groupPayments)
      .where(eq(groupPayments.signature, payment.signature!))
      .limit(1);
    return existing as GroupPayment;
  }

  async decide(paymentId: string, outcome: GroupOutcome) {
    const rows = await this.db.client
      .update(groupPayments)
      .set({
        status: outcome.status,
        decidedBy: outcome.decidedBy,
        decidedAt: outcome.at,
        ...(outcome.signature ? { signature: outcome.signature } : {}),
      })
      .where(
        and(
          eq(groupPayments.id, paymentId),
          inArray(
            groupPayments.status,
            outcome.status === 'sent' ? ['waiting', 'cancelled'] : ['waiting'],
          ),
        ),
      )
      .returning({ id: groupPayments.id });
    return rows.length > 0;
  }

  async openLeaves(groupIds: string[]) {
    if (!groupIds.length) return [];
    return (await this.db.client
      .select()
      .from(groupLeaves)
      .where(
        and(
          inArray(groupLeaves.groupId, groupIds),
          eq(groupLeaves.status, 'waiting'),
        ),
      )) as GroupLeave[];
  }

  insertLeave(leave: LeaveRequest & { requestedAt: Date }) {
    return this.db.withTransaction(async () => {
      const [row] = await this.db.client
        .insert(groupLeaves)
        .values({ ...leave, status: 'waiting' })
        .onConflictDoNothing()
        .returning();
      if (row) {
        await this.db.client.delete(groupLeaves).where(asking(leave));
        return row as GroupLeave;
      }
      const [existing] = await this.db.client
        .select()
        .from(groupLeaves)
        .where(
          and(
            eq(groupLeaves.groupId, leave.groupId),
            eq(groupLeaves.transactionIndex, leave.transactionIndex),
            ne(groupLeaves.status, 'asked'),
          ),
        )
        .limit(1);
      return (existing as GroupLeave | undefined) ?? null;
    });
  }

  async confirmLeave(leaveId: string, by: string | null, at: Date) {
    await this.db.client
      .update(groupLeaves)
      .set({ confirmedBy: by, confirmedAt: at })
      .where(
        and(
          eq(groupLeaves.id, leaveId),
          eq(groupLeaves.status, 'waiting'),
          isNull(groupLeaves.confirmedAt),
        ),
      );
  }

  finishLeave(leave: GroupLeave, at: Date) {
    return this.db.withTransaction(async () => {
      await this.db.client
        .update(groupLeaves)
        .set({ status: 'done', decidedAt: at })
        .where(
          and(eq(groupLeaves.id, leave.id), eq(groupLeaves.status, 'waiting')),
        );
      await this.db.client
        .update(groupMembers)
        .set({ leftAt: at })
        .where(
          and(
            eq(groupMembers.groupId, leave.groupId),
            eq(groupMembers.userId, leave.userId),
            isNull(groupMembers.leftAt),
          ),
        );
    });
  }

  async voidLeave(leaveId: string, at: Date) {
    await this.db.client
      .update(groupLeaves)
      .set({ status: 'void', decidedAt: at })
      .where(
        and(eq(groupLeaves.id, leaveId), eq(groupLeaves.status, 'waiting')),
      );
  }

  close(groupId: string, at: Date, unclear: string[] = []) {
    return this.db.withTransaction(async () => {
      await this.db.client
        .update(groups)
        .set({ status: 'closed', closedAt: at })
        .where(and(eq(groups.id, groupId), eq(groups.status, 'active')));
      await this.db.client
        .update(groupLeaves)
        .set({ status: 'void', decidedAt: at })
        .where(
          and(
            eq(groupLeaves.groupId, groupId),
            eq(groupLeaves.status, 'waiting'),
          ),
        );
      return this.cancelWaiting(groupId, at, unclear);
    });
  }

  closedBefore(userId: string, before: Date) {
    return this.db.client
      .select({ id: groups.id, vaultAddress: groups.vaultAddress })
      .from(groups)
      .innerJoin(groupMembers, eq(groupMembers.groupId, groups.id))
      .where(
        and(
          eq(groupMembers.userId, userId),
          isNull(groupMembers.leftAt),
          eq(groups.status, 'closed'),
          lt(groups.closedAt, before),
          tookPart,
        ),
      )
      .orderBy(desc(groups.closedAt))
      .limit(MAX_CLOSED_GROUPS_READ);
  }

  async reopen(groupId: string) {
    await this.db.client
      .update(groups)
      .set({ status: 'active', closedAt: null })
      .where(and(eq(groups.id, groupId), eq(groups.status, 'closed')));
  }

  private async cancelWaiting(groupId: string, at: Date, except: string[]) {
    return (await this.db.client
      .update(groupPayments)
      .set({ status: 'cancelled', decidedAt: at })
      .where(
        and(
          eq(groupPayments.groupId, groupId),
          eq(groupPayments.status, 'waiting'),
          notInArray(groupPayments.id, except),
        ),
      )
      .returning()) as GroupPayment[];
  }

  async movements(
    groupsIn: Pick<Group, 'id' | 'vaultAddress'>[],
    mint: string,
    limit: number,
  ): Promise<GroupMovements> {
    if (!groupsIn.length) return { movements: [], completeAfter: null };
    const byVault = new Map(groupsIn.map((g) => [g.vaultAddress, g.id]));
    const sentAt = sql<Date>`coalesce(${groupPayments.decidedAt}, ${groupPayments.createdAt})`;
    const receivedAt = sql<Date>`coalesce(${transfers.confirmedAt}, ${transfers.createdAt})`;
    const vaults = [...byVault.keys()];
    const [out, into, fromGroups] = await Promise.all([
      this.db.client
        .select({
          groupId: groupPayments.groupId,
          amountRaw: groupPayments.amountRaw,
          destination: groupPayments.destination,
          decidedAt: groupPayments.decidedAt,
          createdAt: groupPayments.createdAt,
        })
        .from(groupPayments)
        .where(
          and(
            inArray(
              groupPayments.groupId,
              groupsIn.map((g) => g.id),
            ),
            eq(groupPayments.status, 'sent'),
          ),
        )
        .orderBy(desc(sentAt))
        .limit(limit),
      this.db.client
        .select({
          toAddress: transfers.toAddress,
          fromAddress: transfers.fromAddress,
          amountRaw: transfers.amountRaw,
          confirmedAt: transfers.confirmedAt,
          createdAt: transfers.createdAt,
        })
        .from(transfers)
        .where(
          and(
            inArray(transfers.toAddress, vaults),
            eq(transfers.direction, 'SEND'),
            eq(transfers.status, 'CONFIRMED'),
            eq(transfers.mint, mint),
          ),
        )
        .orderBy(desc(receivedAt))
        .limit(limit),
      // A group's payments are kept only as the group's own, so what one
      // group pays another is found from the paying side.
      this.db.client
        .select({
          destination: groupPayments.destination,
          from: groups.vaultAddress,
          amountRaw: groupPayments.amountRaw,
          decidedAt: groupPayments.decidedAt,
          createdAt: groupPayments.createdAt,
        })
        .from(groupPayments)
        .innerJoin(groups, eq(groups.id, groupPayments.groupId))
        .where(
          and(
            inArray(groupPayments.destination, vaults),
            eq(groupPayments.status, 'sent'),
          ),
        )
        .orderBy(desc(sentAt))
        .limit(limit),
    ]);
    const lists = [
      out.map(
        (p): GroupMovement => ({
          groupId: p.groupId,
          direction: 'out',
          amountRaw: p.amountRaw,
          counterparty: p.destination,
          at: p.decidedAt ?? p.createdAt,
        }),
      ),
      into.map(
        (t): GroupMovement => ({
          groupId: byVault.get(t.toAddress)!,
          direction: 'in',
          amountRaw: BigInt(t.amountRaw),
          counterparty: t.fromAddress,
          at: t.confirmedAt ?? t.createdAt,
        }),
      ),
      fromGroups.map(
        (p): GroupMovement => ({
          groupId: byVault.get(p.destination)!,
          direction: 'in',
          amountRaw: p.amountRaw,
          counterparty: p.from,
          at: p.decidedAt ?? p.createdAt,
        }),
      ),
    ];
    // Each list is newest first, so a full one may be missing what came
    // before its last entry.
    const cuts = lists
      .filter((list) => list.length === limit)
      .map((list) => list[list.length - 1].at.getTime());
    return {
      movements: lists.flat().sort((a, b) => b.at.getTime() - a.at.getTime()),
      completeAfter: cuts.length ? new Date(Math.max(...cuts)) : null,
    };
  }
}

/**
 * The vaults of the groups whose money this Consumer has to help move out
 * first: the ones they started, and the open ones they have taken part in.
 * Otherwise anyone could add them to a group, put money in it and keep them
 * from ever deleting their account.
 */
export async function groupVaultsToEmpty(
  client: DbService['client'],
  userId: string,
): Promise<string[]> {
  const rows = await client
    .select({ vault: groups.vaultAddress })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .where(
      and(
        eq(groupMembers.userId, userId),
        isNull(groupMembers.leftAt),
        or(
          and(eq(groups.status, 'active'), tookPart),
          and(eq(groups.status, 'setting-up'), eq(groups.createdBy, userId)),
        ),
      ),
    );
  return rows.map((r) => r.vault);
}
