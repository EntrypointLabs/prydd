import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  getAssociatedTokenAddressSync,
  unpackAccount,
} from '@solana/spl-token';
import { getBase58Decoder } from '@solana/kit';
import {
  Connection,
  PublicKey,
  SendTransactionError,
  TransactionExpiredBlockheightExceededError,
  type AccountInfo,
  type SignatureStatus,
  type TransactionError,
} from '@solana/web3.js';
import { createHash } from 'node:crypto';
import {
  buildCloseGroupPayment,
  buildCreateGroup,
  checkGroupAccounts,
  decodeProposal,
  decodeSettings,
  decodeSpendingLimit,
  deriveProposalAddress,
  fetchProgramConfig,
  fetchSettings,
  groupCashAddress,
  groupPaymentSteps,
  nextSettingsSeed,
  PROGRAM_ID,
  readTransaction,
  type GroupAccounts,
  type GroupAccountTerms,
  type ProposalState,
} from '@prydd/smart-account';

import { SeedTakenError } from '../account/account.errors';
import { isSeedTaken, isSeedTakenOnChain } from '../account/account-chain.web3';
import {
  SETTLEMENT_AUTHORITY_SIGNER,
  type SettlementAuthoritySigner,
} from '../settlement/settlement-authority.interface';
import { withPriorityFee } from '../solana/priority-fee';
import { SOLANA_RPC, type SolanaRpc } from '../solana/solana-rpc.interface';
import { compilePricedPacket } from '../solana/transaction-packet';
import type { ClosedPayment } from './groups';
import { GroupError } from './groups.errors';
import type {
  CreatedGroup,
  GroupSetupState,
  GroupsChain,
} from './groups-chain';

/** getMultipleAccounts takes at most this many addresses. */
const MAX_ACCOUNTS_PER_READ = 100;
/** Far more transactions than a payment ever needs. */
/** A payment is proposed, voted on by at most ten members and closed. */
const HISTORY_LIMIT = 25;

/**
 * Where a Policy account keeps its transaction index: after the
 * discriminator, the settings key, the seed and the bump. Every field before
 * it has a fixed size, so the offset holds whatever the policy contains.
 */
const POLICY_DISCRIMINATOR = createHash('sha256')
  .update('account:Policy')
  .digest()
  .subarray(0, 8);
const POLICY_TRANSACTION_INDEX_OFFSET = 8 + 32 + 8 + 1;
const POLICY_STALE_INDEX_OFFSET = POLICY_TRANSACTION_INDEX_OFFSET + 8;

@Injectable()
export class Web3GroupsChain implements GroupsChain, OnModuleInit {
  private readonly logger = new Logger(Web3GroupsChain.name);
  private rpc!: Connection;

  constructor(
    private readonly config: ConfigService,
    @Inject(SETTLEMENT_AUTHORITY_SIGNER)
    private readonly authority: SettlementAuthoritySigner,
    @Inject(SOLANA_RPC) private readonly solana: SolanaRpc,
  ) {}

  onModuleInit(): void {
    this.rpc = new Connection(
      this.config.getOrThrow<string>('HELIUS_RPC_URL'),
      'confirmed',
    );
  }

  async createGroup(creator: string): Promise<CreatedGroup> {
    const feePayer = new PublicKey(this.authority.address);
    const programConfig = await fetchProgramConfig(this.rpc);
    const settingsSeed = nextSettingsSeed(programConfig);
    const { instruction, addresses } = buildCreateGroup({
      creator: new PublicKey(creator),
      feePayer,
      treasury: programConfig.treasury,
      settingsSeed,
    });
    const instructions = await withPriorityFee(
      this.rpc,
      this.config,
      feePayer,
      [instruction],
    );
    const { blockhash, lastValidBlockHeight } =
      await this.rpc.getLatestBlockhash('confirmed');
    const { unsignedTxBase64 } = compilePricedPacket(
      'group-create',
      feePayer,
      blockhash,
      instructions,
    );

    let signature: string;
    try {
      signature = await this.authority.signAndSend(unsignedTxBase64);
    } catch (cause) {
      const message = describe(cause);
      if (isSeedTaken(message)) {
        this.logger.warn(`group.seed_taken seed=${settingsSeed}`);
        throw new SeedTakenError(`settings seed ${settingsSeed} was taken`);
      }
      throw chainFailed(`Could not create the group: ${message}`);
    }

    const landed = await this.confirm(
      signature,
      blockhash,
      lastValidBlockHeight,
    );
    if (landed && isSeedTakenOnChain(landed)) {
      this.logger.warn(`group.seed_taken seed=${settingsSeed} landed`);
      throw new SeedTakenError(`settings seed ${settingsSeed} was taken`);
    }
    if (landed) {
      throw chainFailed(
        `Group creation ${signature} failed on chain: ${JSON.stringify(landed)}`,
      );
    }
    return {
      settingsSeed,
      settingsAddress: addresses.settings.toBase58(),
      vaultAddress: addresses.vault.toBase58(),
      signature,
    };
  }

  async readSetup(
    settingsAddress: string,
    policies: string[],
    memberCount: number,
  ): Promise<GroupSetupState> {
    const [infos, settings] = await Promise.all([
      this.readMany(policies.map((p) => new PublicKey(p))),
      this.readSettings(settingsAddress),
    ]);
    return {
      policies: new Set(policies.filter((_, i) => infos[i] !== null)),
      membersAdded:
        settings.signers.length === memberCount && settings.timeLockSeconds > 0,
    };
  }

  async checkAccounts(
    terms: GroupAccountTerms,
    membersAdded: boolean,
  ): Promise<string | null> {
    let read: GroupAccounts;
    try {
      // Settings first and the rest no older than it: once they show the
      // members joined, the creator can no longer change anything alone.
      const { context, value: settings } =
        await this.rpc.getAccountInfoAndContext(terms.settings, 'confirmed');
      const asOf = {
        commitment: 'confirmed',
        minContextSlot: context.slot,
      } as const;
      // Every account type the program makes names its settings first.
      const [attached, cash] = await Promise.all([
        this.rpc.getProgramAccounts(PROGRAM_ID, {
          ...asOf,
          filters: [
            { memcmp: { offset: 8, bytes: terms.settings.toBase58() } },
          ],
        }),
        this.rpc.getAccountInfo(
          groupCashAddress(terms.settings, terms.mint),
          asOf,
        ),
      ]);
      read = {
        settings,
        cash,
        attached: attached.map(({ pubkey, account }) => ({
          address: pubkey,
          info: account,
        })),
      };
    } catch (cause) {
      throw chainFailed(
        `Could not read the group's accounts: ${describe(cause)}`,
      );
    }
    return checkGroupAccounts(read, terms, membersAdded);
  }

  async tokenBalances(
    owners: string[],
    mint: PublicKey,
    tokenProgram: PublicKey,
  ): Promise<Map<string, bigint>> {
    const accounts = owners.map((owner) =>
      getAssociatedTokenAddressSync(
        mint,
        new PublicKey(owner),
        true,
        tokenProgram,
      ),
    );
    const infos = await this.readMany(accounts);
    const balances = new Map<string, bigint>();
    owners.forEach((owner, i) => {
      const info = infos[i];
      balances.set(
        owner,
        // Anyone can send SOL to the address before the token account opens.
        info?.owner.equals(tokenProgram)
          ? unpackAccount(accounts[i], info, tokenProgram).amount
          : 0n,
      );
    });
    return balances;
  }

  async readLimit(policy: string) {
    const address = new PublicKey(policy);
    const [info] = await this.readMany([address]);
    if (!info) return null;
    try {
      return decodeSpendingLimit(address, info);
    } catch (cause) {
      throw chainFailed(describe(cause));
    }
  }

  async readTransactionIndex(policy: string): Promise<bigint> {
    return (await this.readPolicy(policy)).readBigUInt64LE(
      POLICY_TRANSACTION_INDEX_OFFSET,
    );
  }

  async readStaleIndex(policy: string): Promise<bigint> {
    return (await this.readPolicy(policy)).readBigUInt64LE(
      POLICY_STALE_INDEX_OFFSET,
    );
  }

  async readSettings(settingsAddress: string) {
    try {
      return await fetchSettings(this.rpc, new PublicKey(settingsAddress));
    } catch (cause) {
      throw chainFailed(
        `Could not read the group settings: ${describe(cause)}`,
      );
    }
  }

  async readSettingsChange(settingsAddress: string, transactionIndex: bigint) {
    const address = new PublicKey(settingsAddress);
    const [settings, proposal] = await this.readMany([
      address,
      deriveProposalAddress(address, transactionIndex),
    ]);
    if (!settings) throw chainFailed(`No group settings at ${settingsAddress}`);
    return {
      settings: decodeSettings(settings),
      proposal: proposal ? decodeProposal(proposal) : null,
    };
  }

  private async readPolicy(policy: string): Promise<Buffer> {
    const [info] = await this.readMany([new PublicKey(policy)]);
    if (
      !info ||
      !info.owner.equals(PROGRAM_ID) ||
      info.data.length < POLICY_STALE_INDEX_OFFSET + 8 ||
      !info.data.subarray(0, 8).equals(POLICY_DISCRIMINATOR)
    ) {
      throw chainFailed(`No policy account at ${policy}`);
    }
    return info.data;
  }

  async readProposals(
    policy: string,
    indexes: bigint[],
  ): Promise<Map<bigint, ProposalState>> {
    const consensus = new PublicKey(policy);
    const infos = await this.readMany(
      indexes.map((index) => deriveProposalAddress(consensus, index)),
    );
    const proposals = new Map<bigint, ProposalState>();
    indexes.forEach((index, i) => {
      const info = infos[i];
      if (info) proposals.set(index, decodeProposal(info));
    });
    return proposals;
  }

  async closedPayment(
    policy: string,
    index: bigint,
  ): Promise<ClosedPayment | null> {
    const proposal = deriveProposalAddress(new PublicKey(policy), index);
    try {
      const history = await this.rpc.getSignaturesForAddress(
        proposal,
        { limit: HISTORY_LIMIT },
        'confirmed',
      );
      let closed = false;
      for (const { signature, err } of history) {
        if (err) continue;
        const tx = await this.rpc.getTransaction(signature, {
          commitment: 'confirmed',
          maxSupportedTransactionVersion: 0,
        });
        if (!tx) return null;
        const steps = groupPaymentSteps(
          tx.transaction.message,
          tx.meta?.loadedAddresses,
          proposal,
        );
        if (steps.executed) return 'executed';
        closed ||= steps.closed;
      }
      return closed && history.length < HISTORY_LIMIT ? 'unexecuted' : null;
    } catch (cause) {
      throw chainFailed(`Could not read the payment: ${describe(cause)}`);
    }
  }

  async sign(
    signedTxBase64: string,
  ): Promise<{ wire: string; signature: string }> {
    if (!this.authority.signTransaction)
      throw chainFailed('The fee payer cannot sign without sending');
    let wire: string;
    try {
      wire = await this.authority.signTransaction(signedTxBase64);
    } catch (cause) {
      throw chainFailed(`The transaction was refused: ${describe(cause)}`);
    }
    const { signatures } = readTransaction(Buffer.from(wire, 'base64'));
    return { wire, signature: getBase58Decoder().decode(signatures[0]) };
  }

  async broadcast(wire: string, signature: string): Promise<void> {
    try {
      await this.solana.sendRawTransaction(wire);
    } catch (cause) {
      // An endpoint checked it and said no, so it cannot land.
      if (cause instanceof SendTransactionError)
        throw chainFailed(`The transaction was refused: ${describe(cause)}`);
      // No endpoint answered. One may have taken it before the line dropped.
      throw stillConfirming(signature, cause);
    }
  }

  async waitFor(
    signature: string,
    signedTxBase64: string,
    lastValidBlockHeight: number,
  ): Promise<void> {
    const blockhash = readTransaction(Buffer.from(signedTxBase64, 'base64'))
      .message.recentBlockhash;
    let err: TransactionError | null;
    try {
      ({
        value: { err },
      } = await this.rpc.confirmTransaction(
        { signature, blockhash, lastValidBlockHeight },
        'confirmed',
      ));
    } catch (cause) {
      if (!(cause instanceof TransactionExpiredBlockheightExceededError))
        throw stillConfirming(signature, cause);
      // Past its last valid block it can no longer land, though it may have
      // landed without being seen. The history says which.
      err = await this.landedError(signature);
    }
    if (err) {
      throw chainFailed(
        `Transaction ${signature} failed on chain: ${JSON.stringify(err)}`,
      );
    }
    this.logger.log(`group.submitted signature=${signature}`);
  }

  async closePayment(policy: string, transactionIndex: bigint): Promise<void> {
    const feePayer = new PublicKey(this.authority.address);
    const instructions = await withPriorityFee(
      this.rpc,
      this.config,
      feePayer,
      [
        buildCloseGroupPayment({
          policy: new PublicKey(policy),
          transactionIndex,
          rentCollector: feePayer,
        }),
      ],
    );
    const { blockhash, lastValidBlockHeight } =
      await this.rpc.getLatestBlockhash('confirmed');
    const { unsignedTxBase64 } = compilePricedPacket(
      'group-close',
      feePayer,
      blockhash,
      instructions,
    );
    const { wire, signature } = await this.sign(unsignedTxBase64);
    await this.broadcast(wire, signature);
    await this.waitFor(signature, unsignedTxBase64, lastValidBlockHeight);
  }

  /** The error an expired transaction landed with, null when it succeeded. */
  private async landedError(
    signature: string,
  ): Promise<TransactionError | null> {
    let status: SignatureStatus | null;
    try {
      ({
        value: [status],
      } = await this.rpc.getSignatureStatuses([signature], {
        searchTransactionHistory: true,
      }));
    } catch (cause) {
      throw stillConfirming(signature, cause);
    }
    if (!status)
      throw chainFailed(`Transaction ${signature} expired without landing`);
    if (status.confirmationStatus === 'processed')
      throw stillConfirming(signature, 'only processed so far');
    return status.err;
  }

  /** The error a landed transaction carries, or null when it succeeded. */
  private async confirm(
    signature: string,
    blockhash: string,
    lastValidBlockHeight: number,
  ): Promise<TransactionError | null> {
    try {
      const confirmation = await this.rpc.confirmTransaction(
        { signature, blockhash, lastValidBlockHeight },
        'confirmed',
      );
      return confirmation.value.err;
    } catch (cause) {
      throw chainFailed(
        `Transaction ${signature} did not confirm: ${describe(cause)}`,
      );
    }
  }

  private async readMany(
    addresses: PublicKey[],
  ): Promise<(AccountInfo<Buffer> | null)[]> {
    const out: (AccountInfo<Buffer> | null)[] = [];
    try {
      for (let i = 0; i < addresses.length; i += MAX_ACCOUNTS_PER_READ) {
        out.push(
          ...(await this.rpc.getMultipleAccountsInfo(
            addresses.slice(i, i + MAX_ACCOUNTS_PER_READ),
            'confirmed',
          )),
        );
      }
    } catch (cause) {
      throw chainFailed(`Could not read accounts: ${describe(cause)}`);
    }
    return out;
  }
}

const failures = new Logger('GroupsChain');

/** The detail is logged, not returned: RPC errors can carry the provider URL. */
function chainFailed(detail: string): GroupError {
  failures.warn(`group.chain_failed ${detail}`);
  return new GroupError(
    'GROUP_CHAIN_FAILED',
    "That didn't go through. Try again.",
  );
}

/**
 * Sent, but the network could not say whether it landed. Sending the same
 * signed transaction again asks again; a fresh payment could pay twice.
 */
function stillConfirming(signature: string, cause: unknown): GroupError {
  failures.warn(
    `group.still_confirming signature=${signature} ${describe(cause)}`,
  );
  return new GroupError(
    'GROUP_STILL_CONFIRMING',
    'This was sent and is still being confirmed. Check the group in a minute before trying again.',
  );
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
