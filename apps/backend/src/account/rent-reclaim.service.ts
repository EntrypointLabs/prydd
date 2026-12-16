import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { isNotNull, eq } from 'drizzle-orm';
import type { TransactionInstruction } from '@solana/web3.js';
import {
  buildCloseSettingsChange,
  type FinishedProposal,
} from '@prydd/smart-account';

import { DbService } from '../db/db.service';
import { recoverySigners, squadsAccounts } from '../db/schema';
import { PROVISIONING_CHAIN, SQUADS_ACCOUNT_STORE } from './account.interface';
import type {
  ProvisioningChain,
  SquadsAccountRow,
  SquadsAccountStore,
} from './account.interface';
import { isProvisioned } from './provisioned';
import { RENT_RECLAIM_CHAIN } from './rent-reclaim.chain';
import type { RentReclaimChain } from './rent-reclaim.chain';

/** Leaves whatever is still walking a change time to read how it ended. */
const SETTLE_WINDOW_SECONDS = 24 * 60 * 60;
/** Two accounts each, so a batch fits one packet with room to spare. */
const CLOSES_PER_TRANSACTION = 5;
const TRANSACTIONS_PER_RUN = 4;

interface Close {
  id: string;
  instruction: TransactionInstruction;
}

/**
 * Takes back the rent the fee wallet paid for settings changes that are over.
 *
 * A change the database still names is left alone: the flows read a missing
 * proposal as one that was never sent, and would send it again. So is every
 * change of an Account that has not finished setting up, where provisioning
 * reads a missing proposal as one written and not yet proposed.
 */
@Injectable()
export class RentReclaimService {
  private readonly logger = new Logger(RentReclaimService.name);
  private running = false;

  constructor(
    private readonly db: DbService,
    @Inject(SQUADS_ACCOUNT_STORE) private readonly store: SquadsAccountStore,
    @Inject(PROVISIONING_CHAIN) private readonly chain: ProvisioningChain,
    @Inject(RENT_RECLAIM_CHAIN) private readonly records: RentReclaimChain,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.reclaim();
    } catch (err) {
      this.logger.warn(`rent_reclaim.failed ${describe(err)}`);
    } finally {
      this.running = false;
    }
  }

  async reclaim(now = new Date()): Promise<number> {
    const closes = await this.closable(now);
    let closed = 0;
    for (
      let at = 0;
      at < closes.length && at < CLOSES_PER_TRANSACTION * TRANSACTIONS_PER_RUN;
      at += CLOSES_PER_TRANSACTION
    ) {
      closed += await this.send(closes.slice(at, at + CLOSES_PER_TRANSACTION));
    }
    if (closed > 0) {
      this.logger.log(
        `rent_reclaim.closed count=${closed} remaining=${closes.length - closed}`,
      );
    }
    return closed;
  }

  private async closable(now: Date): Promise<Close[]> {
    const cutoff = BigInt(
      Math.floor(now.getTime() / 1000) - SETTLE_WINDOW_SECONDS,
    );
    const finished = (
      await this.records.finishedProposals(this.chain.rentPayer)
    ).filter((proposal) => proposal.finishedAt < cutoff);
    if (finished.length === 0) return [];

    // Read after the chain: a change named since then has a higher index.
    const accounts = await this.store.listAll();
    const named = await this.namedByTheDatabase(accounts);
    const unnamed = finished.filter((proposal) => !named.has(idOf(proposal)));
    const unfinished = await this.stillSettingUp(accounts, unnamed);
    const free = unnamed.filter(
      (proposal) => !unfinished.has(proposal.settings.toBase58()),
    );
    const collectors = await this.transactionCollectors(free);

    return free.flatMap((proposal, i) => {
      const transactionRentCollector = collectors[i];
      if (!transactionRentCollector) return [];
      return [
        {
          id: idOf(proposal),
          instruction: buildCloseSettingsChange({
            settings: proposal.settings,
            transactionIndex: proposal.transactionIndex,
            proposalRentCollector: proposal.rentCollector,
            transactionRentCollector,
          }),
        },
      ];
    });
  }

  private async transactionCollectors(proposals: FinishedProposal[]) {
    const collectors: Awaited<
      ReturnType<RentReclaimChain['transactionRentCollectors']>
    > = [];
    // getMultipleAccounts takes at most 100 addresses.
    for (let at = 0; at < proposals.length; at += 100) {
      collectors.push(
        ...(await this.records.transactionRentCollectors(
          proposals.slice(at, at + 100).map((p) => p.transaction),
        )),
      );
    }
    return collectors;
  }

  /**
   * The settings addresses among these whose Account is not set up yet. One
   * that cannot be read counts as not set up.
   */
  private async stillSettingUp(
    accounts: SquadsAccountRow[],
    proposals: FinishedProposal[],
  ): Promise<Set<string>> {
    const candidates = new Set(proposals.map((p) => p.settings.toBase58()));
    const unfinished = new Set<string>();
    for (const account of accounts) {
      if (!candidates.has(account.settingsAddress)) continue;
      try {
        const { timeLockSeconds } = await this.chain.readSettings(
          account.settingsAddress,
        );
        if (await isProvisioned(this.chain, account, timeLockSeconds)) continue;
      } catch (err) {
        this.logger.warn(
          `rent_reclaim.account_unreadable settings=${account.settingsAddress} ${describe(err)}`,
        );
      }
      unfinished.add(account.settingsAddress);
    }
    return unfinished;
  }

  private async namedByTheDatabase(
    accounts: SquadsAccountRow[],
  ): Promise<Set<string>> {
    const named = new Set<string>();
    for (const account of accounts) {
      for (const index of pendingIndexes(account)) {
        named.add(`${account.settingsAddress}:${index}`);
      }
    }
    const recovery = await this.db.client
      .select({
        settingsAddress: squadsAccounts.settingsAddress,
        changeIndex: recoverySigners.changeIndex,
      })
      .from(recoverySigners)
      .innerJoin(
        squadsAccounts,
        eq(recoverySigners.userId, squadsAccounts.userId),
      )
      .where(isNotNull(recoverySigners.changeIndex));
    for (const row of recovery) {
      named.add(`${row.settingsAddress}:${row.changeIndex}`);
    }
    return named;
  }

  /** One refused close fails its whole batch, so a failure goes one by one. */
  private async send(batch: Close[]): Promise<number> {
    try {
      const { unsignedTxBase64 } = await this.chain.compile({
        instructions: batch.map((close) => close.instruction),
      });
      await this.chain.submit(unsignedTxBase64);
      return batch.length;
    } catch (err) {
      if (batch.length === 1) {
        this.logger.warn(
          `rent_reclaim.close_failed change=${batch[0].id} ${describe(err)}`,
        );
        return 0;
      }
      let closed = 0;
      for (const close of batch) closed += await this.send([close]);
      return closed;
    }
  }
}

function idOf(proposal: FinishedProposal): string {
  return `${proposal.settings.toBase58()}:${proposal.transactionIndex}`;
}

function pendingIndexes(account: SquadsAccountRow): string[] {
  return [
    account.pendingApprovalChangeIndex,
    account.pendingPrimaryChangeIndex,
    account.pendingPrimaryCheckoutChangeIndex,
    account.pendingSpendingLimitChangeIndex,
    account.pendingSwapAccessChangeIndex,
    account.pendingOtherAssetsChangeIndex,
  ].filter((index): index is string => !!index);
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
