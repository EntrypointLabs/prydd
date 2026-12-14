import { ABOVE_LIMIT_POLICY_SEED } from './account.interface';
import type { ProvisioningChain, SquadsAccountRow } from './account.interface';

/**
 * Whether provisioning has finished, which no later change can undo.
 *
 * One settings change installs both policies and the time lock, so the lock
 * and the above-limit policy prove it ran. The Spending Limit policy is
 * deliberately not asked about: a Consumer may remove it, and one set again
 * lands at a new seed, so its absence says nothing about provisioning. Asking
 * sent finished Accounts back through a setup the chain refuses.
 */
export async function isProvisioned(
  chain: Pick<ProvisioningChain, 'policyExists'>,
  account: Pick<SquadsAccountRow, 'settingsAddress'>,
  timeLockSeconds: number,
): Promise<boolean> {
  if (timeLockSeconds === 0) return false;
  return chain.policyExists(account.settingsAddress, ABOVE_LIMIT_POLICY_SEED);
}
