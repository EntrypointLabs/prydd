import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { TransactionInstruction } from '@solana/web3.js';
import {
  buildAddCheckoutSwapPolicy,
  nextPolicySeed,
} from '@prydd/smart-account';

import { AccountEventsService } from '../activity/account-events.service';
import { PREPARED_TX_STORE } from '../prepared/prepared-tx.interface';
import type { PreparedTxStore } from '../prepared/prepared-tx.interface';
import { RecoveryService } from '../recovery/recovery.service';
import { AccountCreationError, OtherAssetsError } from './account.errors';
import {
  checkoutSwapSeed,
  PROVISIONING_CHAIN,
  SQUADS_ACCOUNT_STORE,
} from './account.interface';
import type {
  ProvisioningChain,
  SettingsState,
  SquadsAccountRow,
  SquadsAccountStore,
} from './account.interface';
import { OVERLAP_MESSAGE, stillWaiting } from './change-overlap';
import {
  checkoutSwapPolicyOf,
  otherAssetsAvailable,
} from './checkout-swap.config';
import {
  PolicyUpgradeService,
  type PolicyUpgradePlan,
  type PolicyUpgradeStatus,
} from './policy-upgrade.service';

export interface OtherAssetsStatus extends Omit<PolicyUpgradeStatus, 'state'> {
  /** `unavailable` while paying with other assets is switched off here. */
  state: PolicyUpgradeStatus['state'] | 'unavailable';
}

/**
 * Lets an Account made before paying with other assets existed start using
 * it, by adding the checkout-swap policy that signup now writes.
 *
 * Switching the feature off stops new starts only. A change already waiting
 * is still seen through, so an Account is never left with one it cannot
 * finish.
 */
@Injectable()
export class OtherAssetsService extends PolicyUpgradeService {
  protected readonly kind = 'other_assets';
  protected readonly subject = 'Paying with other assets';

  constructor(
    @Inject(SQUADS_ACCOUNT_STORE) store: SquadsAccountStore,
    @Inject(PROVISIONING_CHAIN) chain: ProvisioningChain,
    recovery: RecoveryService,
    events: AccountEventsService,
    @Inject(PREPARED_TX_STORE) prepared: PreparedTxStore,
    private readonly config: ConfigService,
  ) {
    super(store, chain, recovery, events, prepared);
  }

  /** The policy's state, with the switch applied. */
  async availability(userId: string): Promise<OtherAssetsStatus> {
    if (otherAssetsAvailable(this.config)) return this.status(userId);
    const account = await this.store.findByUserId(userId);
    if (!account || !this.pendingIndex(account)) {
      return { state: 'unavailable' };
    }
    const status = await this.status(userId);
    return status.state === 'pending' ? status : { state: 'unavailable' };
  }

  async start(userId: string): Promise<PolicyUpgradePlan> {
    if (!otherAssetsAvailable(this.config)) {
      throw this.refusal('paying with other assets is not available yet');
    }
    return super.start(userId);
  }

  protected pendingIndex(account: SquadsAccountRow): string | null {
    return account.pendingOtherAssetsChangeIndex ?? null;
  }

  protected async isOn(account: SquadsAccountRow): Promise<boolean> {
    const seed = checkoutSwapSeed(account);
    return (
      seed !== null &&
      (await this.chain.policyExists(account.settingsAddress, seed))
    );
  }

  protected stagedPatch(changeIndex: string, settings: SettingsState) {
    return {
      pendingOtherAssetsChangeIndex: changeIndex,
      checkoutSwapPolicySeed: nextPolicySeed(settings),
    };
  }

  protected settledPatch(executed: boolean) {
    return {
      pendingOtherAssetsChangeIndex: null,
      ...(executed ? {} : { checkoutSwapPolicySeed: null }),
    };
  }

  protected policySeed(account: SquadsAccountRow): bigint {
    const seed = checkoutSwapSeed(account);
    if (seed === null) {
      throw new AccountCreationError(
        'the policy for other assets has no place on this Account',
      );
    }
    return seed;
  }

  protected propose(
    account: SquadsAccountRow,
    params: Parameters<PolicyUpgradeService['propose']>[1],
  ): TransactionInstruction[] {
    return buildAddCheckoutSwapPolicy({
      ...checkoutSwapPolicyOf(
        this.config,
        params.addresses.vault,
        this.policySeed(account),
      ),
      addresses: params.addresses,
      primary: params.primary,
      proposer: params.primary,
      rentPayer: params.rentPayer,
      transactionIndex: params.transactionIndex,
    }).propose;
  }

  protected besides(account: SquadsAccountRow) {
    return [
      account.pendingSpendingLimitChangeIndex,
      account.pendingSwapAccessChangeIndex,
    ];
  }

  /**
   * A waiting change that creates a Spending Limit has already been given the
   * next policy seed, and so would this one: whichever landed second would
   * fail.
   */
  protected async assertRoomToStart(
    userId: string,
    account: SquadsAccountRow,
    settings: SettingsState,
  ): Promise<void> {
    await super.assertRoomToStart(userId, account, settings);
    if (
      account.pendingSpendingLimitCreating &&
      (await stillWaiting(
        this.chain,
        account,
        settings,
        account.pendingSpendingLimitChangeIndex,
      ))
    ) {
      throw this.refusal(OVERLAP_MESSAGE['same-place']);
    }
  }

  protected refusal(message: string) {
    return new OtherAssetsError(message);
  }
}
