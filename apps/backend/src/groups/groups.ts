import type { ProposalStatusName } from '@prydd/smart-account';

export const GROUP_KINDS = ['joint', 'trip'] as const;
export type GroupKind = (typeof GROUP_KINDS)[number];
export type GroupStatus = 'setting-up' | 'active';
export type GroupPaymentRoute = 'alone' | 'shared';
export type GroupPaymentStatus = 'waiting' | 'sent' | 'declined';

export const USDC_DECIMALS = 6;
/** Open groups a Consumer started. Groups others add them to never count here. */
export const MAX_GROUPS_STARTED = 10;
/** Every group a Consumer is in is read on each list, so the list stays small. */
export const MAX_GROUPS_JOINED = 30;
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

/** Where a payment ended up, from its proposal on chain, or null while it still waits. */
export function settledAs(
  status: ProposalStatusName,
): Exclude<GroupPaymentStatus, 'waiting'> | null {
  if (status === 'Executed') return 'sent';
  if (status === 'Rejected' || status === 'Cancelled') return 'declined';
  return null;
}
