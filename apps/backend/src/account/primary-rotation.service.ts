import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ServerAnalytics } from '../analytics/server-analytics.service';
import { PublicKey, VersionedTransaction } from '@solana/web3.js';
import { eq } from 'drizzle-orm';
import type { TransactionInstruction } from '@solana/web3.js';
import {
  buildApproveSettingsChange,
  buildCancelSettingsChange,
  buildExecuteSettingsChange,
  buildMoveCheckoutSwapPolicy,
  buildRejectSettingsChange,
  buildRotatePrimarySigner,
  deriveAccountAddresses,
  derivePolicyAddress,
  SETTINGS_TIME_LOCK_SECONDS,
} from '@prydd/smart-account';

import { AccountEventsService } from '../activity/account-events.service';
import { DbService } from '../db/db.service';
import { smartAccounts } from '../db/schema';
import {
  PREPARED_TX_STORE,
  PREPARED_TX_TTL_SECONDS,
} from '../prepared/prepared-tx.interface';
import type { PreparedTxStore } from '../prepared/prepared-tx.interface';
import { RecoveryChallengeService } from '../recovery/recovery-challenge.service';
import { RecoveryService } from '../recovery/recovery.service';
import { NoRotationInFlightError } from '../recovery/recovery.errors';
import { SOLANA_RPC } from '../solana/solana-rpc.interface';
import type { SolanaRpc } from '../solana/solana-rpc.interface';
import { WALLET_PROVIDER } from '../wallet/wallet-provider.interface';
import type { WalletProvider } from '../wallet/wallet-provider.interface';
import { AccountCreationError, PasskeyInUseError } from './account.errors';
import { policyChangeIndexes } from './change-overlap';
import { checkoutSwapPolicyOf } from './checkout-swap.config';
import { OtherAssetsService } from './other-assets.service';
import { SpendingLimitChangeService } from './spending-limit-change.service';
import { SwapAccessService } from './swap-access.service';
import {
  ABOVE_LIMIT_POLICY_SEED,
  checkoutSwapSeed,
  PROVISIONING_CHAIN,
  spendingLimitSeed,
  SQUADS_ACCOUNT_STORE,
} from './account.interface';
import type {
  ProvisioningChain,
  SquadsAccountRow,
  SquadsAccountStore,
} from './account.interface';

export type PrimaryRotationStep =
  /** Votes to stop the changes still waiting, before the swap is proposed. */
  | 'stop-waiting'
  /** Stages the move of the checkout-swap policy, one index below the swap. */
  | 'propose-checkout'
  | 'propose'
  | 'approve-approval'
  | 'approve-recovery'
  | 'waiting'
  | 'execute';

interface StoppableChange {
  index: bigint;
  /** Approved changes are cancelled; open ones are rejected. */
  approved: boolean;
  /** Who has already voted to stop it. */
  votes: string[];
}

export interface PrimaryRotationPlan {
  done: boolean;
  step?: PrimaryRotationStep;
  unsignedTxBase64?: string;
  messageBase64?: string;
  blockhash?: string;
  lastValidBlockHeight?: number;
  changeIndex?: string;
  /** Every device-signed step here is the approval signer's to sign. */
  needsApprovalSignature?: boolean;
  /** ISO-8601. Set only on `waiting`: when the time lock releases. */
  executableAt?: string;
  /** The primary signer this rotation is moving to. */
  newPrimarySigner?: string;
  /**
   * The change moving the checkout-swap policy, when the Account has one.
   * `propose-checkout` stages it, and `execute` lands it just before the swap.
   */
  checkoutChangeIndex?: string;
  /** Where that policy sits, so the phone can check the move's address. */
  checkoutPolicySeed?: string;
}

/**
 * Replaces the Account's primary signer after its passkey is gone.
 *
 * ## Why this is the mirror image of a device rotation
 *
 * A passkey deleted from the platform's password manager is as unrecoverable
 * as a hardware key in a lost phone. The pair meeting the threshold is
 * therefore the Device Key on this phone and the recovery signer in the
 * vault: the approval signer proposes, approves and executes, which is what
 * its Initiate grant exists for, and the emailed code buys S3's vote. The
 * old primary never participates.
 *
 * ## Why the policies ride in the change
 *
 * The primary sits on both spend paths. The spending-limit policy names it
 * alone, the above-limit policy names it beside the approval signer, and each
 * carries its own inline copy of the signer set. A rotation that touched only
 * the Settings would leave every Spend unsignable forever. A Consumer may have
 * removed their Spending Limit, and then only the above-limit policy moves.
 *
 * ## Why the checkout-swap policy moves in a change of its own
 *
 * It names the primary beside Prydd's guard, so it has to move too, but all
 * five rewrites do not fit in one transaction. It is staged one index below
 * the swap and approved by the same two votes, so both wait out the same time
 * lock, and the two execute together, the move first: once the signer set
 * changes, every change still pending is stale.
 *
 * ## Why a waiting change is stopped first
 *
 * A Spending Limit, Swap or other-assets change that is waiting can only be
 * landed or rejected with the passkey, which is the key that is gone, so
 * refusing to start beside one would leave the Consumer with no way out. It
 * cannot be left waiting either: the swap restates the policies as they are
 * when it is proposed, and a change that lands after that makes it fail. The
 * Device Key and the recovery signer are enough to cancel it, so they do, and
 * the swap is proposed from what the Account then holds.
 *
 * ## What the fresh passkey is
 *
 * A new credential means a new wallet-provider user and a new embedded
 * wallet, and the wallet's address is the incoming signer. It is read off a
 * verified identity token rather than the request body, and the binding that
 * makes that passkey open this Account moves only when the change executes.
 */
@Injectable()
export class PrimaryRotationService {
  private readonly logger = new Logger(PrimaryRotationService.name);

  constructor(
    @Inject(SQUADS_ACCOUNT_STORE) private readonly store: SquadsAccountStore,
    @Inject(PROVISIONING_CHAIN) private readonly chain: ProvisioningChain,
    @Inject(WALLET_PROVIDER) private readonly wallet: WalletProvider,
    private readonly recovery: RecoveryService,
    private readonly challenges: RecoveryChallengeService,
    private readonly events: AccountEventsService,
    private readonly db: DbService,
    private readonly config: ConfigService,
    @Inject(SOLANA_RPC) private readonly solana: SolanaRpc,
    /** Same guard as provisioning: the only bytes submitted are bytes we built. */
    @Inject(PREPARED_TX_STORE) private readonly prepared: PreparedTxStore,
    private readonly spendingLimits: SpendingLimitChangeService,
    private readonly swapAccess: SwapAccessService,
    private readonly otherAssets: OtherAssetsService,
    @Optional() private readonly analytics?: ServerAnalytics,
  ) {}

  /**
   * Verifies the fresh passkey's identity and stages the swap.
   *
   * The identity token is the only trusted source of the incoming signer: it
   * proves the caller actually holds a session for that wallet-provider user,
   * where an address in the body could name anybody's wallet.
   */
  async start(
    userId: string,
    grantId: string,
    privyIdToken: string,
  ): Promise<PrimaryRotationPlan> {
    await this.challenges.assertGrant(userId, grantId, 'primary_rotation');
    await this.recovery.assertReleaseAllowed(userId);

    const incoming = await this.wallet.verifyIdToken(privyIdToken);

    return this.store.withUserLock(userId, () =>
      this.stage(userId, grantId, {
        signer: incoming.walletAddress,
        providerId: incoming.providerUserId,
      }),
    );
  }

  private async stage(
    userId: string,
    grantId: string,
    incoming: { signer: string; providerId: string },
  ): Promise<PrimaryRotationPlan> {
    let account = await this.requireAccount(userId);

    if (incoming.signer === account.primarySigner) {
      // The passkey they just used is the one already on the Account. Nothing
      // was lost, and proposing a swap of a key for itself would burn an
      // index and fail at execute.
      return { done: true };
    }

    // A credential can only ever open the account it is bound to, so one
    // bound elsewhere must be refused before it is staged into this signer
    // set: executing would hand two accounts to one identity and break both
    // bindings.
    const [bound] = await this.db.client
      .select({ userId: smartAccounts.userId })
      .from(smartAccounts)
      .where(eq(smartAccounts.providerUserId, incoming.providerId))
      .limit(1);
    if (bound && bound.userId !== userId) {
      throw new PasskeyInUseError(
        'that passkey already belongs to another account',
      );
    }

    if (account.pendingApprovalChangeIndex) {
      // Both write the same signer set and race the same index.
      throw new AccountCreationError(
        'another change to this Account is already in flight',
      );
    }

    if (account.pendingPrimarySigner === incoming.signer) {
      return this.planFrom(userId, grantId, true);
    }

    if (account.pendingPrimaryChangeIndex) {
      // The proposal on chain still carries the earlier passkey. Overwriting
      // the staged columns here would let that proposal execute and then be
      // recorded as if it had installed this one, binding a credential the
      // signer set never accepted.
      account = await this.settleOrRefuse(userId, account);
    }

    account = await this.settlePolicyChanges(account);
    const { changeIndex, checkoutIndex } = await this.nextIndexes(account);

    const staged = await this.store.updateByUserId(userId, {
      pendingPrimarySigner: incoming.signer,
      pendingPrimaryProviderId: incoming.providerId,
      pendingPrimaryChangeIndex: changeIndex.toString(),
      pendingPrimaryCheckoutChangeIndex: checkoutIndex?.toString() ?? null,
    });

    // The phone that can refuse this is the one holding the Device Key, and
    // it is also the one that has to hear about it: an inbox is enough to
    // start this, and the delay only protects somebody who is told it began.
    await this.events.recordSettingsChangeStaged(userId, {
      changeIndex,
      subject: incoming.signer,
      change: 'passkey',
    });

    this.logger.log(
      `primary_rotation.started userId=${userId} index=${changeIndex}`,
    );
    if (policyChangeIndexes(staged).length > 0) {
      return this.planFrom(userId, grantId, true);
    }
    return this.prepare(
      userId,
      staged,
      checkoutIndex === null ? 'propose' : 'propose-checkout',
      changeIndex,
    );
  }

  /** The indexes the swap takes, and the checkout move below it if there is one. */
  private async nextIndexes(
    account: SquadsAccountRow,
  ): Promise<{ changeIndex: bigint; checkoutIndex: bigint | null }> {
    const { transactionIndex } = await this.chain.readSettings(
      account.settingsAddress,
    );
    const checkoutSeed = checkoutSwapSeed(account);
    const moves =
      checkoutSeed !== null &&
      (await this.chain.policyExists(account.settingsAddress, checkoutSeed));
    return {
      changeIndex: transactionIndex + (moves ? 2n : 1n),
      checkoutIndex: moves ? transactionIndex + 1n : null,
    };
  }

  /** Records every policy change that is over, so the row matches the chain. */
  private async settlePolicyChanges(
    account: SquadsAccountRow,
  ): Promise<SquadsAccountRow> {
    if (policyChangeIndexes(account).length === 0) return account;
    await this.spendingLimits.settleIfOver(account.userId);
    await this.swapAccess.settleIfOver(account.userId);
    await this.otherAssets.settleIfOver(account.userId);
    return this.requireAccount(account.userId);
  }

  next(userId: string, grantId?: string): Promise<PrimaryRotationPlan> {
    return this.planFrom(userId, grantId, true);
  }

  /** Mirrors DeviceRotationService.planFrom, including the mayApprove guard. */
  private async planFrom(
    userId: string,
    grantId: string | undefined,
    mayApprove: boolean,
  ): Promise<PrimaryRotationPlan> {
    const account = await this.requireAccount(userId);
    const changeIndex = account.pendingPrimaryChangeIndex
      ? BigInt(account.pendingPrimaryChangeIndex)
      : null;
    if (changeIndex === null || !account.pendingPrimarySigner) {
      return { done: true };
    }

    const proposal = await this.chain.readProposal(
      account.settingsAddress,
      changeIndex,
    );
    if (!proposal) {
      const staging = await this.stagingStep(account, changeIndex);
      if (staging) {
        // Only ever true before the first proposal: once the swap is staged,
        // no policy change can start.
        if (policyChangeIndexes(account).length > 0) {
          const stopping = await this.stopWaitingChanges(
            userId,
            grantId,
            account,
            mayApprove,
          );
          return stopping ?? this.restage(userId, account);
        }
        return this.prepare(userId, account, staging, changeIndex);
      }
      await this.resolveWithoutProposal(account, changeIndex);
      await this.prepared.delete(preparedKey(userId));
      return { done: true };
    }

    if (proposal.settled) {
      await this.settle(account, proposal.status === 'Executed');
      await this.prepared.delete(preparedKey(userId));
      return { done: true };
    }

    const approved = proposal.approved ?? [];
    if (!approved.includes(account.approvalSigner)) {
      return this.prepare(userId, account, 'approve-approval', changeIndex);
    }

    const held = await this.heldRecoveryAddresses(userId);
    if (!held.some((address) => approved.includes(address))) {
      if (!mayApprove) {
        return {
          done: false,
          step: 'approve-recovery',
          changeIndex: changeIndex.toString(),
          newPrimarySigner: account.pendingPrimarySigner,
        };
      }
      await this.approveAsRecovery(userId, grantId, account, changeIndex);
      return this.planFrom(userId, grantId, false);
    }

    const executableAt = this.executableAt(proposal.statusTimestamp);
    if (executableAt && executableAt.getTime() > Date.now()) {
      return {
        done: false,
        step: 'waiting',
        changeIndex: changeIndex.toString(),
        executableAt: executableAt.toISOString(),
        newPrimarySigner: account.pendingPrimarySigner ?? undefined,
      };
    }

    return this.prepare(userId, account, 'execute', changeIndex);
  }

  /**
   * The next vote needed to stop the changes still waiting, or null once none
   * can land. An approved change is cancelled and an open one rejected; either
   * takes the Device Key and the recovery signer.
   */
  private async stopWaitingChanges(
    userId: string,
    grantId: string | undefined,
    account: SquadsAccountRow,
    mayApprove: boolean,
  ): Promise<PrimaryRotationPlan | null> {
    const waiting: StoppableChange[] = [];
    for (const index of policyChangeIndexes(account)) {
      const proposal = await this.chain.readProposal(
        account.settingsAddress,
        BigInt(index),
      );
      if (!proposal || proposal.settled) continue;
      const approved = proposal.status === 'Approved';
      waiting.push({
        index: BigInt(index),
        approved,
        votes: approved ? proposal.cancelled : proposal.rejected,
      });
    }
    if (waiting.length === 0) return null;

    const addresses = deriveAccountAddresses(account.settingsSeed);
    const votesBy = (signer: string) =>
      waiting
        .filter((change) => !change.votes.includes(signer))
        .map((change) =>
          (change.approved
            ? buildCancelSettingsChange
            : buildRejectSettingsChange)({
            addresses,
            transactionIndex: change.index,
            signer: new PublicKey(signer),
          }),
        );

    const changeIndex = BigInt(account.pendingPrimaryChangeIndex as string);
    const deviceVotes = votesBy(account.approvalSigner);
    if (deviceVotes.length > 0) {
      return this.pin(userId, account, 'stop-waiting', changeIndex, {
        instructions: deviceVotes,
      });
    }
    if (!mayApprove) {
      return {
        done: false,
        step: 'approve-recovery',
        changeIndex: changeIndex.toString(),
        newPrimarySigner: account.pendingPrimarySigner ?? undefined,
      };
    }
    // The grant is left unspent: the same code still has to approve the swap.
    const signature = await this.signAsRecovery(userId, grantId, votesBy);
    this.logger.log(
      `primary_rotation.waiting_changes_stopped userId=${userId} indexes=${waiting.map((change) => change.index).join(',')} signature=${signature}`,
    );
    return this.planFrom(userId, grantId, false);
  }

  /** Takes the indexes again, from what the stopped changes left behind. */
  private async restage(
    userId: string,
    account: SquadsAccountRow,
  ): Promise<PrimaryRotationPlan> {
    const settled = await this.settlePolicyChanges(account);
    const { changeIndex, checkoutIndex } = await this.nextIndexes(settled);
    const staged = await this.store.updateByUserId(userId, {
      pendingPrimaryChangeIndex: changeIndex.toString(),
      pendingPrimaryCheckoutChangeIndex: checkoutIndex?.toString() ?? null,
    });
    return this.prepare(
      userId,
      staged,
      checkoutIndex === null ? 'propose' : 'propose-checkout',
      changeIndex,
    );
  }

  async submit(userId: string, signedTxBase64: string): Promise<string> {
    await this.requireAccount(userId);
    await this.assertMatchesPreparedStep(userId, signedTxBase64);

    const signature = await this.chain.submit(signedTxBase64);
    await this.prepared.delete(preparedKey(userId));
    this.logger.log(
      `primary_rotation.step_landed userId=${userId} signature=${signature}`,
    );
    return signature;
  }

  /** Mirrors DeviceRotationService.settleOrRefuse. */
  private async settleOrRefuse(
    userId: string,
    account: SquadsAccountRow,
  ): Promise<SquadsAccountRow> {
    const changeIndex = BigInt(account.pendingPrimaryChangeIndex as string);
    const inFlight = new AccountCreationError(
      'a passkey replacement is already in flight; finish or reject it first',
    );

    const proposal = await this.chain.readProposal(
      account.settingsAddress,
      changeIndex,
    );
    if (proposal) {
      if (!proposal.settled) throw inFlight;
      await this.settle(account, proposal.status === 'Executed');
    } else if (await this.stagingStep(account, changeIndex)) {
      throw inFlight;
    } else {
      await this.resolveWithoutProposal(account, changeIndex);
    }
    await this.prepared.delete(preparedKey(userId));
    return this.requireAccount(userId);
  }

  /**
   * Which proposal to stage next, or null when the indexes have moved on
   * without this rotation and it can never be proposed.
   */
  private async stagingStep(
    account: SquadsAccountRow,
    changeIndex: bigint,
  ): Promise<'propose' | 'propose-checkout' | null> {
    const settings = await this.chain.readSettings(account.settingsAddress);
    const next = settings.transactionIndex + 1n;
    const checkoutIndex = this.checkoutIndexOf(account);
    if (checkoutIndex === null) {
      return changeIndex === next ? 'propose' : null;
    }
    if (checkoutIndex === next) return 'propose-checkout';
    if (changeIndex !== next) return null;
    // Whatever took the index below is not the move unless it was proposed
    // here, and the swap must not be staged without it.
    const move = await this.chain.readProposal(
      account.settingsAddress,
      checkoutIndex,
    );
    return move && !move.settled ? 'propose' : null;
  }

  private checkoutIndexOf(account: SquadsAccountRow): bigint | null {
    return account.pendingPrimaryCheckoutChangeIndex
      ? BigInt(account.pendingPrimaryCheckoutChangeIndex)
      : null;
  }

  /** Mirrors DeviceRotationService.resolveWithoutProposal. */
  private async resolveWithoutProposal(
    account: SquadsAccountRow,
    changeIndex: bigint,
  ): Promise<void> {
    if (await this.rotationLanded(account)) {
      await this.commit(account);
      return;
    }
    await this.store.updateByUserId(account.userId, {
      pendingPrimarySigner: null,
      pendingPrimaryProviderId: null,
      pendingPrimaryChangeIndex: null,
      pendingPrimaryCheckoutChangeIndex: null,
    });
    await this.events.recordSettingsChangeRejected(account.userId, {
      changeIndex,
      subject: account.pendingPrimarySigner,
    });
    this.logger.warn(
      `primary_rotation.stale_index_cleared userId=${account.userId} index=${changeIndex}`,
    );
  }

  private async rotationLanded(account: SquadsAccountRow): Promise<boolean> {
    if (!account.pendingPrimarySigner) return false;
    const signers = (
      await this.chain.readSettings(account.settingsAddress)
    ).signers.map((signer) => signer.key.toBase58());
    return (
      signers.includes(account.pendingPrimarySigner) &&
      !signers.includes(account.primarySigner)
    );
  }

  private async approveAsRecovery(
    userId: string,
    grantId: string | undefined,
    account: SquadsAccountRow,
    changeIndex: bigint,
  ): Promise<void> {
    const addresses = deriveAccountAddresses(account.settingsSeed);
    const checkoutIndex = this.checkoutIndexOf(account);
    // One recovery session, one signature: the move and the swap are voted
    // through together so they wait out the same time lock.
    const signature = await this.signAsRecovery(userId, grantId, (signer) =>
      [...(checkoutIndex === null ? [] : [checkoutIndex]), changeIndex].map(
        (transactionIndex) =>
          buildApproveSettingsChange({
            addresses,
            transactionIndex,
            signer: new PublicKey(signer),
          }),
      ),
    );
    await this.challenges.consume(grantId as string);
    this.logger.log(
      `primary_rotation.recovery_approved userId=${userId} signature=${signature}`,
    );
  }

  private async signAsRecovery(
    userId: string,
    grantId: string | undefined,
    votesBy: (signer: string) => TransactionInstruction[],
  ): Promise<string> {
    if (!grantId) {
      throw new NoRotationInFlightError(
        'this step needs a verified recovery session',
      );
    }
    const grant = await this.challenges.assertGrant(
      userId,
      grantId,
      'primary_rotation',
    );
    if (!grant.target) {
      throw new NoRotationInFlightError(
        'this recovery session names no address',
      );
    }
    const signer = await this.recovery.signerAnchoredOn(userId, grant.target);
    const compiled = await this.chain.compile({
      instructions: votesBy(signer.address),
    });
    const transaction = await this.recovery.approveWithRecoverySigner(
      userId,
      VersionedTransaction.deserialize(
        Buffer.from(compiled.unsignedTxBase64, 'base64'),
      ),
      signer.id,
    );
    return this.chain.submit(
      Buffer.from(transaction.serialize()).toString('base64'),
    );
  }

  /**
   * Commits the swap, or forgets it.
   *
   * Execution is also when the credential binding moves: the fresh passkey's
   * wallet-provider user takes over the smart_accounts row, so from the next
   * sign-in the new passkey opens this Account and the old one opens nothing.
   */
  private async settle(
    account: SquadsAccountRow,
    executed: boolean,
  ): Promise<void> {
    const changeIndex = account.pendingPrimaryChangeIndex;
    if (
      executed &&
      account.pendingPrimarySigner &&
      account.pendingPrimaryProviderId
    ) {
      // An executed proposal at the index proves a change landed there, not
      // that it was this one. Rebinding the credential on that alone would
      // hand the Account to a passkey the signer set never took.
      if (!(await this.rotationLanded(account))) {
        this.logger.error(
          `primary_rotation.signer_set_mismatch userId=${account.userId} index=${changeIndex}`,
        );
        throw new AccountCreationError(
          'the executed change did not install the staged primary signer',
        );
      }
      await this.commit(account);
    } else {
      await this.store.updateByUserId(account.userId, {
        pendingPrimarySigner: null,
        pendingPrimaryProviderId: null,
        pendingPrimaryChangeIndex: null,
        pendingPrimaryCheckoutChangeIndex: null,
      });
      if (changeIndex) {
        await this.events.recordSettingsChangeRejected(account.userId, {
          changeIndex,
          subject: account.pendingPrimarySigner,
        });
      }
    }

    this.logger.log(
      `primary_rotation.settled userId=${account.userId} executed=${executed}`,
    );
  }

  private async commit(account: SquadsAccountRow): Promise<void> {
    const newSigner = account.pendingPrimarySigner as string;
    await this.db.client
      .update(smartAccounts)
      .set({
        providerUserId: account.pendingPrimaryProviderId as string,
        walletAddress: newSigner,
        updatedAt: new Date(),
      })
      .where(eq(smartAccounts.userId, account.userId));
    await this.store.updateByUserId(account.userId, {
      primarySigner: newSigner,
      pendingPrimarySigner: null,
      pendingPrimaryProviderId: null,
      pendingPrimaryChangeIndex: null,
      pendingPrimaryCheckoutChangeIndex: null,
    });
    const enrolled = await this.events.recordPasskeyEnrolled(account.userId, {
      credentialId: newSigner,
    });
    const executed = account.pendingPrimaryChangeIndex
      ? await this.events.recordSettingsChangeExecuted(account.userId, {
          changeIndex: account.pendingPrimaryChangeIndex,
          subject: newSigner,
        })
      : null;
    // Either record being new means this call committed the rotation.
    if (enrolled || executed) {
      this.analytics?.capture(
        'server_account_change_completed',
        { consumerId: account.userId },
        { kind: 'primary_rotation' },
      );
    }
    // Best-effort; the reconciler is the safety net, and a rotation that
    // executed must not be reported failed over a webhook registration.
    try {
      await this.solana.registerWebhookAddress(newSigner);
    } catch (err) {
      this.logger.error(
        `Failed to register webhook address for ${newSigner} (continuing; reconciler will catch up)`,
        err,
      );
    }
  }

  private async prepare(
    userId: string,
    account: SquadsAccountRow,
    step: PrimaryRotationStep,
    changeIndex: bigint,
  ): Promise<PrimaryRotationPlan> {
    return this.pin(
      userId,
      account,
      step,
      changeIndex,
      await this.build(account, step, changeIndex),
    );
  }

  private async pin(
    userId: string,
    account: SquadsAccountRow,
    step: PrimaryRotationStep,
    changeIndex: bigint,
    {
      instructions,
      checkoutChangeIndex,
    }: { instructions: TransactionInstruction[]; checkoutChangeIndex?: bigint },
  ): Promise<PrimaryRotationPlan> {
    const unsigned = await this.chain.compile({ instructions });
    await this.prepared.set(
      preparedKey(userId),
      unsigned.messageBase64,
      PREPARED_TX_TTL_SECONDS,
    );

    this.logger.log(
      `primary_rotation.step userId=${userId} step=${step} index=${changeIndex}`,
    );

    return {
      done: false,
      step,
      ...unsigned,
      changeIndex: changeIndex.toString(),
      needsApprovalSignature: true,
      newPrimarySigner: account.pendingPrimarySigner ?? undefined,
      checkoutChangeIndex: checkoutChangeIndex?.toString(),
      checkoutPolicySeed:
        checkoutChangeIndex === undefined
          ? undefined
          : checkoutSwapSeed(account)?.toString(),
    };
  }

  private async build(
    account: SquadsAccountRow,
    step: PrimaryRotationStep,
    transactionIndex: bigint,
  ): Promise<{
    instructions: TransactionInstruction[];
    checkoutChangeIndex?: bigint;
  }> {
    const addresses = deriveAccountAddresses(account.settingsSeed);
    const approval = new PublicKey(account.approvalSigner);
    const rentPayer = new PublicKey(this.chain.rentPayer);
    const checkoutIndex = this.checkoutIndexOf(account);
    // The Device Key votes in the same transaction it proposes in, which
    // saves the Consumer a confirmation per proposal.
    const approve = (index: bigint) =>
      buildApproveSettingsChange({
        addresses,
        transactionIndex: index,
        signer: approval,
      });

    if (step === 'propose-checkout') {
      const seed = checkoutSwapSeed(account);
      if (
        !account.pendingPrimarySigner ||
        checkoutIndex === null ||
        seed === null
      ) {
        throw new NoRotationInFlightError('no checkout move is staged');
      }
      const { propose } = buildMoveCheckoutSwapPolicy({
        ...checkoutSwapPolicyOf(this.config, addresses.vault, seed),
        addresses,
        newPrimary: new PublicKey(account.pendingPrimarySigner),
        proposer: approval,
        rentPayer,
        transactionIndex: checkoutIndex,
      });
      return {
        instructions: [...propose, approve(checkoutIndex)],
        checkoutChangeIndex: checkoutIndex,
      };
    }

    if (step === 'propose') {
      if (!account.pendingPrimarySigner) {
        throw new NoRotationInFlightError('no rotation is staged');
      }
      // Both read live. A PolicyUpdate replaces the whole spending-limit
      // policy, so the limit is restated from what the chain holds rather
      // than from what provisioning wrote, and the signer set is what says
      // the approval signer may propose at all.
      const [settings, hasLimit] = await Promise.all([
        this.chain.readSettings(account.settingsAddress),
        this.hasSpendingLimit(account),
      ]);
      const currentLimit = hasLimit
        ? await this.chain.readSpendingLimit(
            account.settingsAddress,
            spendingLimitSeed(account),
          )
        : null;
      const { propose } = buildRotatePrimarySigner({
        addresses,
        oldPrimary: new PublicKey(account.primarySigner),
        newPrimary: new PublicKey(account.pendingPrimarySigner),
        approval,
        signers: settings.signers,
        spendingLimitSeed: spendingLimitSeed(account),
        currentLimit,
        aboveLimitSeed: ABOVE_LIMIT_POLICY_SEED,
        proposer: approval,
        rentPayer,
        transactionIndex,
      });
      return { instructions: [...propose, approve(transactionIndex)] };
    }

    if (step === 'execute') {
      // The same policies the proposal rewrites, in the same order. Reading
      // again is safe because every limit change is stopped before the
      // rotation is proposed and none can start after, so the limit cannot
      // come or go in between.
      const policies = [
        ...((await this.hasSpendingLimit(account))
          ? [
              derivePolicyAddress(
                addresses.settings,
                spendingLimitSeed(account),
              ),
            ]
          : []),
        derivePolicyAddress(addresses.settings, ABOVE_LIMIT_POLICY_SEED),
      ];
      const rotation = buildExecuteSettingsChange({
        addresses,
        transactionIndex,
        signer: approval,
        rentPayer,
        policies,
      });
      const checkoutSeed = checkoutSwapSeed(account);
      if (
        checkoutSeed === null ||
        !(await this.moveIsExecutable(account, checkoutIndex))
      ) {
        return { instructions: [rotation] };
      }
      // The move goes first. Executing the swap marks every pending change
      // stale, the move included.
      return {
        instructions: [
          buildExecuteSettingsChange({
            addresses,
            transactionIndex: checkoutIndex as bigint,
            signer: approval,
            rentPayer,
            policies: [derivePolicyAddress(addresses.settings, checkoutSeed)],
          }),
          rotation,
        ],
        checkoutChangeIndex: checkoutIndex as bigint,
      };
    }

    return { instructions: [approve(transactionIndex)] };
  }

  /**
   * Whether the move can land beside the swap. One the Consumer rejected is
   * left behind rather than holding the swap up: the passkey still moves, and
   * only paying from held tokens stays with the retired key.
   */
  private async moveIsExecutable(
    account: SquadsAccountRow,
    checkoutIndex: bigint | null,
  ): Promise<boolean> {
    if (checkoutIndex === null) return false;
    const move = await this.chain.readProposal(
      account.settingsAddress,
      checkoutIndex,
    );
    return !!move && !move.settled && move.status === 'Approved';
  }

  private hasSpendingLimit(account: SquadsAccountRow): Promise<boolean> {
    return this.chain.policyExists(
      account.settingsAddress,
      spendingLimitSeed(account),
    );
  }

  private async heldRecoveryAddresses(userId: string): Promise<string[]> {
    const signers = await this.recovery.list(userId);
    const held = signers
      .filter(
        (signer) =>
          signer.channel === 'email' && signer.status !== 'pending_add',
      )
      .map((signer) => signer.address);
    if (held.length === 0) {
      throw new NoRotationInFlightError(
        'this Account has no email recovery signer',
      );
    }
    return held;
  }

  private executableAt(statusTimestamp: bigint | null): Date | null {
    if (statusTimestamp === null) return null;
    return new Date(
      (Number(statusTimestamp) + SETTINGS_TIME_LOCK_SECONDS) * 1000,
    );
  }

  private async assertMatchesPreparedStep(
    userId: string,
    signedTxBase64: string,
  ): Promise<void> {
    const expected = await this.prepared.get<string>(preparedKey(userId));
    if (!expected) {
      throw new AccountCreationError(
        'No rotation step is awaiting a signature for this Consumer',
      );
    }

    let submitted: string;
    try {
      submitted = Buffer.from(
        VersionedTransaction.deserialize(
          Buffer.from(signedTxBase64, 'base64'),
        ).message.serialize(),
      ).toString('base64');
    } catch {
      throw new AccountCreationError(
        'signedTxBase64 is not a valid transaction',
      );
    }

    if (submitted !== expected) {
      throw new AccountCreationError(
        'signed transaction does not match the prepared rotation step',
      );
    }
  }

  private async requireAccount(userId: string): Promise<SquadsAccountRow> {
    const account = await this.store.findByUserId(userId);
    if (!account) {
      throw new AccountCreationError('No Account exists for this Consumer');
    }
    return account;
  }
}

function preparedKey(userId: string): string {
  return `primary-rotation:${userId}`;
}
