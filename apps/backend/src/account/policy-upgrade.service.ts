import { Inject, Logger } from '@nestjs/common';
import {
  PublicKey,
  VersionedTransaction,
  type TransactionInstruction,
} from '@solana/web3.js';
import {
  buildApproveSettingsChange,
  buildExecuteSettingsChange,
  deriveAccountAddresses,
  derivePolicyAddress,
  SETTINGS_TIME_LOCK_SECONDS,
  type AccountAddresses,
} from '@prydd/smart-account';

import { AccountEventsService } from '../activity/account-events.service';
import {
  PREPARED_TX_STORE,
  PREPARED_TX_TTL_SECONDS,
} from '../prepared/prepared-tx.interface';
import type { PreparedTxStore } from '../prepared/prepared-tx.interface';
import { RecoveryService } from '../recovery/recovery.service';
import type { StagedChangeKind } from '../notifications/security-notice.service';
import { AccountCreationError } from './account.errors';
import { PROVISIONING_CHAIN, SQUADS_ACCOUNT_STORE } from './account.interface';
import type {
  ProposalState,
  ProvisioningChain,
  SettingsState,
  SquadsAccountRow,
  SquadsAccountStore,
} from './account.interface';
import {
  KEY_CHANGE_WAITING,
  OVERLAP_MESSAGE,
  overlapBlocker,
  STILL_SENDING,
} from './change-overlap';

export type PolicyUpgradeStep =
  /** Propose and both approvals in one transaction: one confirmation. */
  | 'stage'
  /** An approval the staging transaction did not carry. */
  | 'approve'
  | 'waiting'
  | 'execute';

export interface PolicyUpgradeStatus {
  /**
   * `ready` when the Account has what the change gives it, `off` when it needs
   * the change, `pending` while that change is in flight.
   */
  state: 'ready' | 'off' | 'pending';
  /** ISO-8601. When a pending change can land. Absent until it is approved. */
  executableAt?: string;
}

export interface PolicyUpgradePlan {
  done: boolean;
  step?: PolicyUpgradeStep;
  unsignedTxBase64?: string;
  messageBase64?: string;
  blockhash?: string;
  lastValidBlockHeight?: number;
  /** The Settings `transactionIndex` this change occupies. */
  changeIndex?: string;
  /** ISO-8601. Set only on `waiting`: when the time lock releases. */
  executableAt?: string;
  needsApprovalSignature?: boolean;
}

/** The columns of the Account that a change of this kind writes. */
type AccountPatch = Partial<Omit<SquadsAccountRow, 'userId'>>;

/**
 * Gives an Account one policy change it was set up without.
 *
 * A policy keeps the terms it was created with, so an Account made before a
 * feature existed needs a settings change to use it: both of the Account's
 * keys, then the 24 hour lock.
 *
 * The lock is not negotiable, and that is the point of it. Widening what the
 * keys can do instantly is exactly what someone holding a stolen pair would
 * want, so it gets the same window to be noticed and rejected as a change of
 * signer.
 *
 * Propose and both approvals travel in one transaction, so the Consumer
 * confirms once. Every decision is re-read from the chain rather than stored,
 * so an interrupted change resumes where the chain says it is.
 */
export abstract class PolicyUpgradeService {
  protected readonly logger = new Logger(this.constructor.name);

  /** Which change this is, in notices, logs and the prepared-step key. */
  protected abstract readonly kind: StagedChangeKind;
  /** What the change is called wherever the Consumer is told about it. */
  protected abstract readonly subject: string;

  constructor(
    @Inject(SQUADS_ACCOUNT_STORE) protected readonly store: SquadsAccountStore,
    @Inject(PROVISIONING_CHAIN) protected readonly chain: ProvisioningChain,
    protected readonly recovery: RecoveryService,
    protected readonly events: AccountEventsService,
    @Inject(PREPARED_TX_STORE) protected readonly prepared: PreparedTxStore,
  ) {}

  /** The index of the change in flight, or null when nothing is staged. */
  protected abstract pendingIndex(account: SquadsAccountRow): string | null;

  /** Whether the Account already has what the change gives it. */
  protected abstract isOn(account: SquadsAccountRow): Promise<boolean>;

  /** What to write down as the change is staged at `changeIndex`. */
  protected abstract stagedPatch(
    changeIndex: string,
    settings: SettingsState,
  ): AccountPatch;

  /** What to write down once the change has landed, or never will. */
  protected abstract settledPatch(executed: boolean): AccountPatch;

  /** The seed of the one policy the change writes. */
  protected abstract policySeed(account: SquadsAccountRow): bigint;

  protected abstract propose(
    account: SquadsAccountRow,
    params: {
      addresses: AccountAddresses;
      primary: PublicKey;
      approval: PublicKey;
      rentPayer: PublicKey;
      transactionIndex: bigint;
    },
  ): TransactionInstruction[];

  /** The other changes that may wait beside this one. */
  protected abstract besides(
    account: SquadsAccountRow,
  ): (string | null | undefined)[];

  protected abstract refusal(message: string): Error;

  async status(userId: string): Promise<PolicyUpgradeStatus> {
    const account = await this.requireAccount(userId);
    const index = this.pendingIndex(account);
    if (await this.isOn(account)) {
      // The app walks a change only while this says `pending`. One that
      // landed just before the app closed would otherwise stay recorded as in
      // flight for good, and block every other change to the Account.
      if (index) await this.reconcile(userId);
      return { state: 'ready' };
    }
    if (!index) return { state: 'off' };

    const proposal = await this.chain.readProposal(
      account.settingsAddress,
      BigInt(index),
    );
    if (!proposal) {
      await this.releaseIfAbandoned(userId, index);
      return { state: 'off' };
    }
    // Settled without taking effect: rejected, or overtaken. Cleared here
    // because nothing else will be: the app only walks a change that is
    // pending, and a rejection is made from another screen.
    if (proposal.settled) {
      await this.reconcile(userId);
      return { state: 'off' };
    }
    // Nothing is counting down until both keys have approved, so the
    // Consumer still has something to confirm and `start` takes it up again.
    const executableAt = this.executableAt(account, proposal);
    if (!executableAt) return { state: 'off' };
    return { state: 'pending', executableAt: executableAt.toISOString() };
  }

  private async reconcile(userId: string): Promise<void> {
    try {
      await this.next(userId);
    } catch (err) {
      this.logger.warn(
        `${this.kind}.reconcile_failed userId=${userId} reason=${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Forgets a change that was staged here and never reached the chain: the
   * Consumer dismissed the confirmation, or signing failed. While its
   * transaction could still be signed and sent it is left alone.
   */
  private async releaseIfAbandoned(
    userId: string,
    changeIndex: string,
  ): Promise<void> {
    await this.store.withUserLock(userId, async () => {
      const account = await this.requireAccount(userId);
      if (this.pendingIndex(account) !== changeIndex) return;
      if (await this.prepared.get<string>(this.preparedKey(userId))) return;
      const proposal = await this.chain.readProposal(
        account.settingsAddress,
        BigInt(changeIndex),
      );
      if (proposal) return;
      await this.settle(userId, account, changeIndex, false);
    });
  }

  /** Stages the change and returns the one transaction that carries it. */
  async start(userId: string): Promise<PolicyUpgradePlan> {
    // Reading the next index and staging against it are two statements; two
    // starts that cross in between would claim the same index.
    return this.store.withUserLock(userId, () => this.stage(userId));
  }

  private async stage(userId: string): Promise<PolicyUpgradePlan> {
    let account = await this.requireAccount(userId);
    if (await this.isOn(account)) {
      throw this.refusal(`${this.subject} is already on for this Account`);
    }
    if (this.pendingIndex(account)) {
      // A change the Consumer began and did not finish confirming is taken
      // up where it stopped, not refused: otherwise a dismissed prompt would
      // leave it unable to be turned on at all.
      const open = await this.next(userId);
      if (open.step === 'stage' || open.step === 'approve') return open;
      if (!open.done) {
        throw this.refusal(`${this.subject} is already being turned on`);
      }
      account = await this.requireAccount(userId);
    }
    const settings = await this.chain.readSettings(account.settingsAddress);
    await this.assertRoomToStart(userId, account, settings);

    const changeIndex = (settings.transactionIndex + 1n).toString();
    const patch = this.stagedPatch(changeIndex, settings);
    const instructions = this.build(
      { ...account, ...patch },
      changeIndex,
      'stage',
    );

    await this.store.updateByUserId(userId, patch);
    // Announced at staging rather than when a watcher next sees it on chain:
    // the notice is the Consumer's warning that the delay has started.
    await this.events.recordSettingsChangeStaged(userId, {
      changeIndex,
      subject: this.subject,
      change: this.kind,
    });
    this.logger.log(
      `${this.kind}.started userId=${userId} index=${changeIndex}`,
    );
    return this.pin(userId, changeIndex, 'stage', instructions);
  }

  /**
   * The next step for the change in flight, or `done` when there is none.
   *
   * Also the reconciler: nothing else settles a staged change, so the app
   * calls this until it says done.
   */
  async next(userId: string): Promise<PolicyUpgradePlan> {
    const account = await this.requireAccount(userId);
    const changeIndex = this.pendingIndex(account);
    if (!changeIndex) return { done: true };

    const proposal = await this.chain.readProposal(
      account.settingsAddress,
      BigInt(changeIndex),
    );

    if (!proposal) {
      const settings = await this.chain.readSettings(account.settingsAddress);
      if (BigInt(changeIndex) === settings.transactionIndex + 1n) {
        return this.prepare(userId, account, changeIndex, 'stage');
      }
      // The index moved on without this change, so it can never be proposed.
      await this.settle(userId, account, changeIndex, false);
      return { done: true };
    }

    if (proposal.settled) {
      // Only `Executed` means the chain took it: a fully approved change can
      // still be rejected inside the window.
      await this.settle(
        userId,
        account,
        changeIndex,
        proposal.status === 'Executed',
      );
      return { done: true };
    }

    if (missingApprovals(account, proposal).length > 0) {
      return this.prepare(userId, account, changeIndex, 'approve', proposal);
    }

    const executableAt = this.executableAt(account, proposal);
    if (executableAt && executableAt.getTime() > Date.now()) {
      return {
        done: false,
        step: 'waiting',
        changeIndex,
        executableAt: executableAt.toISOString(),
      };
    }

    return this.prepare(userId, account, changeIndex, 'execute');
  }

  async submit(userId: string, signedTxBase64: string): Promise<string> {
    await this.requireAccount(userId);
    await this.assertMatchesPreparedStep(userId, signedTxBase64);

    const signature = await this.chain.submit(signedTxBase64);
    await this.prepared.delete(this.preparedKey(userId));
    this.logger.log(
      `${this.kind}.step_landed userId=${userId} signature=${signature}`,
    );
    return signature;
  }

  /**
   * Records how the change ended, when it has: landed, stopped, or never
   * proposed. One that can still land is left as it is.
   *
   * Throws while a transaction that stages it could still be on its way. The
   * chain shows nothing for it yet, and handing its index to another change
   * would leave the two claiming the same one.
   */
  async settleIfOver(userId: string): Promise<void> {
    const account = await this.requireAccount(userId);
    const changeIndex = this.pendingIndex(account);
    if (!changeIndex) return;
    // Read before the proposal: a submit clears it only once its transaction
    // is confirmed, so one that is gone has nothing left to appear.
    const inFlight = await this.prepared.get<string>(this.preparedKey(userId));
    const proposal = await this.chain.readProposal(
      account.settingsAddress,
      BigInt(changeIndex),
    );
    if (proposal && !proposal.settled) return;
    if (!proposal && inFlight) throw new AccountCreationError(STILL_SENDING);
    await this.settle(
      userId,
      account,
      changeIndex,
      proposal?.status === 'Executed',
    );
  }

  private async settle(
    userId: string,
    account: SquadsAccountRow,
    changeIndex: string,
    executed: boolean,
  ): Promise<void> {
    if (executed) {
      // An executed proposal at an index proves some change landed there, not
      // that it was this one, so the policy is read back before saying so.
      if (!(await this.isOn(account))) {
        this.logger.error(
          `${this.kind}.not_applied userId=${userId} index=${changeIndex}`,
        );
        throw new AccountCreationError(
          `the executed change did not turn on ${this.subject}`,
        );
      }
      await this.events.recordSettingsChangeExecuted(userId, {
        changeIndex,
        subject: this.subject,
      });
    } else {
      await this.events.recordSettingsChangeRejected(userId, {
        changeIndex,
        subject: this.subject,
      });
    }

    await this.store.updateByUserId(userId, this.settledPatch(executed));
    await this.prepared.delete(this.preparedKey(userId));
    this.logger.log(
      `${this.kind}.settled userId=${userId} index=${changeIndex} executed=${executed}`,
    );
  }

  /**
   * Another change to a policy may wait beside this one. A rotation or a
   * recovery key change may not: landing either cancels whatever is staged
   * behind it.
   */
  protected async assertRoomToStart(
    userId: string,
    account: SquadsAccountRow,
    settings: SettingsState,
  ): Promise<void> {
    if (
      account.pendingApprovalChangeIndex ||
      account.pendingPrimaryChangeIndex
    ) {
      throw this.refusal('another change to this Account is already in flight');
    }
    if (await this.recovery.pendingChange(userId)) {
      throw this.refusal(KEY_CHANGE_WAITING);
    }
    for (const index of this.besides(account)) {
      const blocker = await overlapBlocker(
        this.chain,
        account,
        settings,
        index,
        'proposed',
      );
      if (blocker) throw this.refusal(OVERLAP_MESSAGE[blocker]);
    }
  }

  private async prepare(
    userId: string,
    account: SquadsAccountRow,
    changeIndex: string,
    step: PolicyUpgradeStep,
    proposal?: ProposalState,
  ): Promise<PolicyUpgradePlan> {
    return this.pin(
      userId,
      changeIndex,
      step,
      this.build(account, changeIndex, step, proposal),
      step === 'approve' && proposal
        ? missingApprovals(account, proposal).includes(account.approvalSigner)
        : step === 'stage',
    );
  }

  private async pin(
    userId: string,
    changeIndex: string,
    step: PolicyUpgradeStep,
    instructions: TransactionInstruction[],
    needsApprovalSignature = step === 'stage',
  ): Promise<PolicyUpgradePlan> {
    const unsigned = await this.chain.compile({ instructions });
    await this.prepared.set(
      this.preparedKey(userId),
      unsigned.messageBase64,
      PREPARED_TX_TTL_SECONDS,
    );
    this.logger.log(
      `${this.kind}.step userId=${userId} step=${step} index=${changeIndex}`,
    );
    return {
      done: false,
      step,
      ...unsigned,
      changeIndex,
      needsApprovalSignature,
    };
  }

  private build(
    account: SquadsAccountRow,
    changeIndex: string,
    step: PolicyUpgradeStep,
    proposal?: ProposalState,
  ): TransactionInstruction[] {
    const addresses = deriveAccountAddresses(account.settingsSeed);
    const primary = new PublicKey(account.primarySigner);
    const approval = new PublicKey(account.approvalSigner);
    // The authority pays and never signs for the Account.
    const rentPayer = new PublicKey(this.chain.rentPayer);
    const transactionIndex = BigInt(changeIndex);
    const approve = (signer: PublicKey) =>
      buildApproveSettingsChange({ addresses, transactionIndex, signer });

    if (step === 'stage') {
      return [
        ...this.propose(account, {
          addresses,
          primary,
          approval,
          rentPayer,
          transactionIndex,
        }),
        approve(primary),
        approve(approval),
      ];
    }

    if (step === 'execute') {
      return [
        buildExecuteSettingsChange({
          addresses,
          transactionIndex,
          signer: primary,
          rentPayer,
          policies: [
            derivePolicyAddress(addresses.settings, this.policySeed(account)),
          ],
        }),
      ];
    }

    return missingApprovals(account, proposal).map((signer) =>
      approve(new PublicKey(signer)),
    );
  }

  private preparedKey(userId: string): string {
    return `${this.kind}:${userId}`;
  }

  /**
   * When the change becomes executable, which is also the deadline for
   * rejecting it. The lock runs from the moment the quorum was reached.
   */
  private executableAt(
    account: SquadsAccountRow,
    proposal: ProposalState,
  ): Date | null {
    if (
      proposal.statusTimestamp === null ||
      missingApprovals(account, proposal).length > 0
    ) {
      return null;
    }
    return new Date(
      (Number(proposal.statusTimestamp) + SETTINGS_TIME_LOCK_SECONDS) * 1000,
    );
  }

  private async requireAccount(userId: string): Promise<SquadsAccountRow> {
    const account = await this.store.findByUserId(userId);
    if (!account) {
      throw new AccountCreationError('No Account exists for this Consumer');
    }
    return account;
  }

  private async assertMatchesPreparedStep(
    userId: string,
    signedTxBase64: string,
  ): Promise<void> {
    const expected = await this.prepared.get<string>(this.preparedKey(userId));
    if (!expected) {
      throw new AccountCreationError(
        `No ${this.subject} step is awaiting a signature for this Consumer`,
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
        `signed transaction does not match the prepared ${this.subject} step`,
      );
    }
  }
}

function missingApprovals(
  account: SquadsAccountRow,
  proposal?: ProposalState,
): string[] {
  const approved = proposal?.approved ?? [];
  return [account.primarySigner, account.approvalSigner].filter(
    (signer) => !approved.includes(signer),
  );
}
