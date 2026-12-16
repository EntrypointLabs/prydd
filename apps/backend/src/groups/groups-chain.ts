import type { PublicKey } from '@solana/web3.js';
import type { ProposalState, SpendingLimit } from '@prydd/smart-account';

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
  /** The proposals under `policy` at these indexes. Closed ones are absent. */
  readProposals(
    policy: string,
    indexes: bigint[],
  ): Promise<Map<bigint, ProposalState>>;
  /** Adds the fee payer's signature, broadcasts, and waits for it to land. */
  submit(signedTxBase64: string, lastValidBlockHeight: number): Promise<string>;
}
