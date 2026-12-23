import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import {
  groupMembers,
  groupPayments,
  groups,
  smartAccounts,
  transfers,
} from '../db/schema';
import type {
  GroupKind,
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
  memberCount: number;
  dailyLimitRaw: bigint;
  status: GroupStatus;
  createdAt: Date;
  activatedAt: Date | null;
}

export interface GroupMember {
  groupId: string;
  userId: string;
  signer: string;
  position: number;
  joinedAt: Date;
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
  'id' | 'status' | 'createdAt' | 'activatedAt'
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
  /** How many groups this Consumer started and is in, set up or not. */
  startedCount(userId: string): Promise<number>;
  create(group: NewGroup, members: NewGroupMember[]): Promise<Group>;
  /**
   * Oldest first. Of the groups others added this Consumer to and they have
   * not taken part in, only the newest, so nobody can bury their own.
   */
  forUser(userId: string): Promise<Group[]>;
  /** The vaults that have to be empty before this Consumer can delete. */
  vaultsToEmpty(userId: string): Promise<string[]>;
  find(groupId: string): Promise<Group | null>;
  /** In policy order, the creator first. */
  members(groupId: string): Promise<GroupMember[]>;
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
  /** False when the payment was no longer waiting. */
  decide(paymentId: string, outcome: GroupOutcome): Promise<boolean>;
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
        and(eq(groupMembers.userId, userId), eq(groups.createdBy, userId)),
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
          eq(groups.status, 'active'),
          ne(groups.createdBy, groupMembers.userId),
          tookPart,
        ),
      )
      .groupBy(groupMembers.userId);
    return new Map(rows.map((r) => [r.userId, Number(r.n)]));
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
      .where(eq(groupMembers.userId, userId))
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
      .where(eq(groupMembers.groupId, groupId))
      .orderBy(asc(groupMembers.position));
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
          eq(groupPayments.status, 'waiting'),
        ),
      )
      .returning({ id: groupPayments.id });
    return rows.length > 0;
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
        or(
          and(eq(groups.status, 'active'), tookPart),
          eq(groups.createdBy, userId),
        ),
      ),
    );
  return rows.map((r) => r.vault);
}
