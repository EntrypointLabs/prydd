import { Injectable } from '@nestjs/common';
import type { TransactionInstruction } from '@solana/web3.js';
import {
  ABOVE_LIMIT_PROGRAM_ALLOWLIST,
  buildUpdateAboveLimitAllowlist,
} from '@prydd/smart-account';

import { SwapAccessError } from './account.errors';
import { ABOVE_LIMIT_POLICY_SEED } from './account.interface';
import type { SquadsAccountRow } from './account.interface';
import { PolicyUpgradeService } from './policy-upgrade.service';

/**
 * Turns Swap on for an Account that was set up before Swap existed.
 *
 * A swap runs under the above-limit policy, and a policy keeps the list of
 * programs it was created with. An Account provisioned before the swap
 * program joined that list has to have its policy rewritten.
 */
@Injectable()
export class SwapAccessService extends PolicyUpgradeService {
  protected readonly kind = 'swap_access';
  protected readonly subject = 'Swap';

  protected pendingIndex(account: SquadsAccountRow): string | null {
    return account.pendingSwapAccessChangeIndex ?? null;
  }

  /** Whether the Account's policy already admits every program on the list. */
  protected async isOn(account: SquadsAccountRow): Promise<boolean> {
    const allowed = await this.chain.readAllowedPrograms(
      account.settingsAddress,
      ABOVE_LIMIT_POLICY_SEED,
    );
    return ABOVE_LIMIT_PROGRAM_ALLOWLIST.every((program) =>
      allowed.some((admitted) => admitted.equals(program)),
    );
  }

  protected stagedPatch(changeIndex: string) {
    return { pendingSwapAccessChangeIndex: changeIndex };
  }

  protected settledPatch() {
    return { pendingSwapAccessChangeIndex: null };
  }

  protected policySeed(): bigint {
    return ABOVE_LIMIT_POLICY_SEED;
  }

  protected propose(
    _account: SquadsAccountRow,
    params: Parameters<PolicyUpgradeService['propose']>[1],
  ): TransactionInstruction[] {
    return buildUpdateAboveLimitAllowlist({
      ...params,
      aboveLimitSeed: ABOVE_LIMIT_POLICY_SEED,
      proposer: params.primary,
    }).propose;
  }

  protected besides(account: SquadsAccountRow) {
    return [
      account.pendingSpendingLimitChangeIndex,
      account.pendingOtherAssetsChangeIndex,
    ];
  }

  protected refusal(message: string) {
    return new SwapAccessError(message);
  }
}
