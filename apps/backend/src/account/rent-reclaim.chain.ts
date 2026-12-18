import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Connection, PublicKey } from '@solana/web3.js';
import { PROGRAM_ID } from '@sqds/smart-account';
import {
  decodeFinishedProposal,
  PROPOSAL_RENT_COLLECTOR_OFFSET,
  settingsTransactionRentCollector,
  type FinishedProposal,
} from '@prydd/smart-account';

export const RENT_RECLAIM_CHAIN = Symbol('RentReclaimChain');

export interface RentReclaimChain {
  /** Finished proposals whose rent goes back to `collector`. */
  finishedProposals(collector: string): Promise<FinishedProposal[]>;

  /** Per address, who a settings transaction's rent goes to, if it is one. */
  transactionRentCollectors(
    transactions: PublicKey[],
  ): Promise<(PublicKey | null)[]>;
}

@Injectable()
export class Web3RentReclaimChain implements RentReclaimChain, OnModuleInit {
  private rpc!: Connection;

  constructor(private readonly config: ConfigService) {}

  onModuleInit(): void {
    this.rpc = new Connection(
      this.config.getOrThrow<string>('HELIUS_RPC_URL'),
      'confirmed',
    );
  }

  async finishedProposals(collector: string): Promise<FinishedProposal[]> {
    const found = await this.rpc.getProgramAccounts(PROGRAM_ID, {
      filters: [
        {
          memcmp: { offset: PROPOSAL_RENT_COLLECTOR_OFFSET, bytes: collector },
        },
      ],
    });
    return found.flatMap(({ account }) => {
      const proposal = decodeFinishedProposal(account);
      return proposal ? [proposal] : [];
    });
  }

  async transactionRentCollectors(
    transactions: PublicKey[],
  ): Promise<(PublicKey | null)[]> {
    if (transactions.length === 0) return [];
    const infos = await this.rpc.getMultipleAccountsInfo(transactions);
    return infos.map((info) => settingsTransactionRentCollector(info));
  }
}
