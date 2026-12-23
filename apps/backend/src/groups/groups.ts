import type { ProposalStatusName } from '@prydd/smart-account';

export const GROUP_KINDS = ['joint', 'trip'] as const;
export type GroupKind = (typeof GROUP_KINDS)[number];
export type GroupStatus = 'setting-up' | 'active' | 'closed';
export type GroupPaymentRoute = 'alone' | 'shared';
export type GroupPaymentStatus = 'waiting' | 'sent' | 'declined' | 'cancelled';
/** Whether a payment had gone out when its proposal was closed. */
export type ClosedPayment = 'executed' | 'unexecuted';
/** A leave is `asked` from before it is signed until it is staged on chain. */
export type GroupLeaveStatus = 'asked' | 'waiting' | 'done' | 'void';

export const USDC_DECIMALS = 6;
/** Open groups a Consumer started. Groups others add them to never count here. */
export const MAX_GROUPS_STARTED = 10;
/** Every group a Consumer is in is read on each list, so the list stays small. */
export const MAX_GROUPS_JOINED = 30;
/**
 * How many a Consumer may start, whether or not they are still open. Prydd
 * pays to open one and never gets that back.
 */
export const GROUPS_STARTED = { max: 10, days: 30 } as const;
/**
 * Leaves that came to nothing, or still wait. Prydd pays to stage each one
 * and gets it back about a day later, so a day is what these cover.
 */
export const LEAVES_ASKED = { perGroup: 3, perUser: 5, hours: 24 } as const;
export const ACTIVITY_LIMIT = 30;
/**
 * How many movements each way the group list hands the balance chart. The
 * chart reaches back only as far as both these and the personal history the
 * app has loaded are complete.
 */
export const MOVEMENT_LIMIT = 200;

export function shortAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

/**
 * How a payment whose proposal is gone ended, or null while its history
 * cannot say.
 */
export function closedAs(
  outcome: ClosedPayment | null,
  voided: boolean,
): Exclude<GroupPaymentStatus, 'waiting'> | null {
  if (!outcome) return null;
  if (outcome === 'executed') return 'sent';
  return voided ? 'cancelled' : 'declined';
}

/** Where a payment ended up, from its proposal on chain, or null while it still waits. */
export function settledAs(
  status: ProposalStatusName,
): Exclude<GroupPaymentStatus, 'waiting'> | null {
  if (status === 'Executed') return 'sent';
  if (status === 'Rejected' || status === 'Cancelled') return 'declined';
  return null;
}
