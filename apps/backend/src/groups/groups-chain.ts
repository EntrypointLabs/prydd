import type { PublicKey } from '@solana/web3.js';
import type {
  GroupAccountTerms,
  ProposalState,
  SettingsState,
  SpendingLimit,
} from '@prydd/smart-account';

import type { ClosedPayment } from './groups';

export const GROUPS_CHAIN = Symbol('GroupsChain');

export interface CreatedGroup {
  settingsSeed: bigint;
  settingsAddress: string;
  vaultAddress: string;
  signature: string;
}

export interface GroupSetupState {
  /** The policy accounts, among those asked about, that exist. */
  policies: Set<string>;
  /** The closing change landed: every member signs, under the time lock. */
  membersAdded: boolean;
}

/**
 * Chain reads and writes for groups. Every read throws on failure rather than
 * reporting an absence, because the service decides what to sign from them.
 */
export interface GroupsChain {
  /**
   * Creates the group with the creator as its only signer, paid for by the
   * fee payer. Throws {@link SeedTakenError} when another creator took the
   * settings seed first, which is a retry rather than a failure.
   */
  createGroup(creator: string): Promise<CreatedGroup>;
  readSetup(
    settingsAddress: string,
    policies: string[],
    memberCount: number,
  ): Promise<GroupSetupState>;
  /**
   * Why the group's accounts are not exactly what setup makes, or null.
   * `membersAdded` says whether the step adding the other members landed.
   */
  checkAccounts(
    terms: GroupAccountTerms,
    membersAdded: boolean,
  ): Promise<string | null>;
  /** Each owner's balance in its associated account for `mint`; missing means none. */
  tokenBalances(
    owners: string[],
    mint: PublicKey,
    tokenProgram: PublicKey,
  ): Promise<Map<string, bigint>>;
  /** Null while the policy does not exist yet. */
  readLimit(policy: string): Promise<SpendingLimit | null>;
  /** The index of the last transaction created under this policy. */
  readTransactionIndex(policy: string): Promise<bigint>;
  /**
   * Proposals under this policy at or below this index can no longer be
   * approved: the program moves it up when the policy's signers change.
   */
  readStaleIndex(policy: string): Promise<bigint>;
  readSettings(settingsAddress: string): Promise<SettingsState>;
  /**
   * The settings and the proposal behind one change to them, null once it is
   * closed. Both from the same slot: a change that lands between two reads
   * would look settled without having taken effect.
   */
  readSettingsChange(
    settingsAddress: string,
    transactionIndex: bigint,
  ): Promise<{ settings: SettingsState; proposal: ProposalState | null }>;
  /** The proposals under `policy` at these indexes. Closed ones are absent. */
  readProposals(
    policy: string,
    indexes: bigint[],
  ): Promise<Map<bigint, ProposalState>>;
  /**
   * How a payment ended whose proposal is closed, from its history on chain.
   * Null when the history does not show it closing.
   */
  closedPayment(policy: string, index: bigint): Promise<ClosedPayment | null>;
  /**
   * Adds the fee payer's signature without sending. The signature names the
   * transaction, so it can be kept before the transaction goes out.
   */
  sign(signedTxBase64: string): Promise<{ wire: string; signature: string }>;
  /**
   * Sends a fully signed transaction. Throws GROUP_CHAIN_FAILED when it was
   * refused, so it cannot land, and GROUP_STILL_CONFIRMING when no endpoint
   * answered, so it may have.
   */
  broadcast(wire: string, signature: string): Promise<void>;
  /**
   * Waits for a sent transaction to land. Throws GROUP_CHAIN_FAILED when it
   * failed or can no longer land, and GROUP_STILL_CONFIRMING when the
   * network could not say either way.
   */
  waitFor(
    signature: string,
    signedTxBase64: string,
    lastValidBlockHeight: number,
  ): Promise<void>;
  /**
   * Closes a settled payment the fee payer paid rent for, which anyone may do
   * once it is settled, and takes the rent back.
   */
  closePayment(policy: string, transactionIndex: bigint): Promise<void>;
}
