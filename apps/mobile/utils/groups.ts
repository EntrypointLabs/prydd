import { z } from "zod";
import { formatUsdFromString } from "@/utils/balances";

import { JAR_ARTS } from "@/utils/jars";

const integer = z.string().regex(/^\d+$/);
const art = z.enum(JAR_ARTS).catch("home");

export const GROUP_KINDS = ["joint", "trip"] as const;
export type GroupKind = (typeof GROUP_KINDS)[number];

/** What each preset starts with; both can be changed before creating. */
export const GROUP_PRESETS: Record<
  GroupKind,
  {
    title: string;
    line: string;
    art: (typeof JAR_ARTS)[number];
    dailyLimit: number;
    placeholder: string;
  }
> = {
  joint: {
    title: "Joint account",
    line: "Bills and a home, shared",
    art: "home",
    dailyLimit: 200,
    placeholder: "Our home",
  },
  trip: {
    title: "Trip pot",
    line: "Everyone chips in",
    art: "travel",
    dailyLimit: 100,
    placeholder: "Lisbon trip",
  },
};

export const GROUP_LIMITS = [50, 100, 200, 500] as const;
export const GROUP_MAX_OTHERS = 4;

const person = z.object({
  userId: z.string(),
  name: z.string().nullable(),
  isMe: z.boolean(),
});

export const GroupSummarySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  kind: z.enum(GROUP_KINDS).catch("joint"),
  art,
  status: z.enum(["setting-up", "active"]),
  memberCount: z.number().int().positive(),
  vaultAddress: z.string(),
  balanceRaw: integer,
  waitingCount: z.number().int().nonnegative(),
});
export type GroupSummary = z.infer<typeof GroupSummarySchema>;

export const GroupMovementSchema = z.object({
  groupId: z.string(),
  direction: z.enum(["in", "out"]),
  amountRaw: integer,
  /** Who paid in, or who was paid. */
  counterparty: z.string(),
  at: z.string(),
});

export const GroupListSchema = z.object({
  groups: z.array(
    GroupSummarySchema.extend({
      /** Whether its money has to go out before the Consumer can delete. */
      mustEmpty: z.boolean().default(true),
    })
  ),
  /** Newest first: payments out, and money Prydd Accounts put in. */
  movements: z.array(GroupMovementSchema).default([]),
  /**
   * Null when `movements` holds every one. Otherwise only what happened after
   * this time is all there.
   */
  movementsCompleteAfter: z.string().nullable().default(null),
  /**
   * Whether there is room for another group. A group someone else is still
   * setting up is listed but does not use up any.
   */
  canCreate: z.boolean().default(true),
});
export type GroupList = z.infer<typeof GroupListSchema>;

/**
 * Each group's money moving, as a change to the Consumer's total, which holds
 * every group's whole balance. Money moved between their own Account and a
 * group, or between two of their groups, leaves the total where it was, so it
 * is left out.
 */
export function groupMoves(
  list: GroupList | undefined,
  { self }: { self: string | undefined }
): { at: number; delta: number }[] {
  if (!list) return [];
  const own = new Set(list.groups.map((g) => g.vaultAddress));
  if (self) own.add(self);
  return list.movements
    .filter((m) => !own.has(m.counterparty))
    .map((m) => ({
      at: Date.parse(m.at),
      delta: (Number(m.amountRaw) / 1e6) * (m.direction === "out" ? -1 : 1),
    }))
    .filter((m) => Number.isFinite(m.at));
}

/**
 * The earliest time, in ms, from which `groupMoves` holds every movement.
 * Replaying anything older would skip what the list left out.
 */
export function groupMovesFrom(list: GroupList | undefined): number {
  const cut = list?.movementsCompleteAfter;
  return cut ? Date.parse(cut) + 1 : -Infinity;
}

/**
 * What the Consumer's groups hold, in dollars. Null until the list has been
 * read: no groups is zero, groups that could not be read are unknown.
 */
export function groupsUsd(list: GroupList | undefined): number | null {
  return list
    ? list.groups.reduce((n, g) => n + Number(g.balanceRaw) / 1e6, 0)
    : null;
}

/**
 * What has to leave the Consumer's groups before they can delete their
 * account. Money in a group they were only added to is not theirs to move.
 */
export function groupsToEmptyUsd(list: GroupList | undefined): number | null {
  return groupsUsd(
    list && { ...list, groups: list.groups.filter((g) => g.mustEmpty) }
  );
}

export const GroupPaymentWaitingSchema = z.object({
  id: z.string(),
  amountRaw: integer,
  recipientLabel: z.string(),
  destination: z.string(),
  note: z.string().nullable(),
  proposedBy: person,
  createdAt: z.string(),
  transactionIndex: integer,
  myVote: z.enum(["approved", "declined"]).nullable().catch(null),
});
export type GroupPaymentWaiting = z.infer<typeof GroupPaymentWaitingSchema>;

export const GroupActivitySchema = z.object({
  id: z.string(),
  amountRaw: integer,
  recipientLabel: z.string(),
  by: person,
  status: z.enum(["waiting", "sent", "declined"]),
  route: z.enum(["alone", "shared"]),
  createdAt: z.string(),
});
export type GroupActivity = z.infer<typeof GroupActivitySchema>;

export const GroupMemberSchema = person.extend({
  isCreator: z.boolean(),
  position: z.number().int().nonnegative(),
  signer: z.string(),
});
export type GroupMember = z.infer<typeof GroupMemberSchema>;

export const GroupDetailSchema = GroupSummarySchema.extend({
  settingsAddress: z.string(),
  dailyLimitRaw: integer,
  myRemainingTodayRaw: integer,
  members: z.array(GroupMemberSchema),
  waiting: z.array(GroupPaymentWaitingSchema),
  activity: z.array(GroupActivitySchema),
});
export type GroupDetail = z.infer<typeof GroupDetailSchema>;

export interface GroupInput {
  name: string;
  kind: GroupKind;
  art: (typeof JAR_ARTS)[number];
  memberNames: string[];
  dailyLimitRaw: string;
}

export const GroupSetupStepSchema = z.union([
  z.object({ done: z.literal(true) }),
  z.object({
    done: z.literal(false),
    step: z.number().int(),
    steps: z.number().int(),
    transactionBase64: z.string(),
    lastValidBlockHeight: z.number(),
  }),
]);

export const GroupPaymentPreparedSchema = z.object({
  route: z.enum(["alone", "shared"]),
  transactionBase64: z.string(),
  lastValidBlockHeight: z.number(),
  destination: z.string(),
  recipientLabel: z.string(),
  transactionIndex: integer.nullable(),
});
export type GroupPaymentPrepared = z.infer<typeof GroupPaymentPreparedSchema>;

export const GroupDecisionPreparedSchema = z.object({
  transactionBase64: z.string(),
  lastValidBlockHeight: z.number(),
});

export const GroupSubmitResultSchema = z.object({
  signature: z.string(),
  status: z.string().optional(),
  paymentId: z.string().optional(),
});

export function rawToDollars(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  return Number(BigInt(raw)) / 1e6;
}

export function dollarsToRaw(dollars: number): string {
  return String(BigInt(Math.round(dollars * 100)) * 10_000n);
}

/**
 * The line under an amount going into a group once the new-recipient fee
 * applies. Like a Send's, the fee comes out of the amount. Null when free.
 */
export function addMoneyFeeNote(
  typedRaw: bigint,
  feeRaw: bigint
): string | null {
  if (feeRaw === 0n) return null;
  const fee = rawDollars(feeRaw);
  if (typedRaw === 0n) return `${fee} new recipient fee.`;
  return typedRaw > feeRaw
    ? `${fee} new recipient fee. The group gets ${rawDollars(typedRaw - feeRaw)}.`
    : `Add more than the ${fee} new recipient fee.`;
}

function rawDollars(raw: bigint): string {
  return formatUsdFromString(String(Number(raw) / 1e6));
}

/** "You", "@tolu", or "Someone" for a member with no Prydd name. */
export function personLabel(p: { name: string | null; isMe: boolean }) {
  if (p.isMe) return "You";
  return p.name ? `@${p.name}` : "Someone";
}

export function initialOf(p: { name: string | null; isMe: boolean }) {
  if (p.isMe) return "Y";
  return (p.name?.[0] ?? "?").toUpperCase();
}

/** Whether a typed recipient is a Solana address rather than a Prydd name. */
export function looksLikeAddress(value: string) {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value.trim());
}

/** A Prydd name as typed, without the @ and in the case names are stored. */
export function normaliseName(value: string) {
  return value.trim().replace(/^@/, "").toLowerCase();
}
