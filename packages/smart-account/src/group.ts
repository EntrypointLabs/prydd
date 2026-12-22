import {
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  type AccountInfo,
  type AccountMeta,
  type LoadedAddresses,
  type VersionedMessage,
} from "@solana/web3.js";
import {
  accounts,
  generated,
  getTransactionPda,
  instructions,
  PROGRAM_ID,
  types,
  utils,
} from "@sqds/smart-account";

import { deriveAccountAddresses, derivePolicyAddress } from "./pda.js";
import { buildCloseSettingsChange, type LimitPeriod } from "./policy.js";
import { TOKEN_PROGRAM_ID } from "./programs.js";
import { associatedTokenAddress, transferChecked } from "./spend.js";
import type { AccountAddresses } from "./types.js";

const { Permissions } = types;
const ACCOUNT_INDEX = 0;
/** The Token program's TransferChecked. The mint is its second account. */
const TRANSFER_CHECKED = 12;

/**
 * Two members approve anything a single member's limit does not cover, and
 * any settings change. A group of two is a joint account where each partner
 * approves the other's large spends.
 */
export const GROUP_THRESHOLD = 2;
export const GROUP_MIN_MEMBERS = 2;
export const GROUP_MAX_MEMBERS = 5;

/**
 * The shared policy carries one instruction constraint per program and the
 * only program a group pays through is SPL Token. Its index is what a payment
 * names, so the list is fixed rather than configurable.
 */
export const GROUP_SHARED_PROGRAMS: readonly PublicKey[] = [TOKEN_PROGRAM_ID];

export class InvalidGroupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidGroupError";
  }
}

export interface GroupMemberTerms {
  /** The member's primary signer, the key they already spend with. */
  signer: PublicKey;
  /** What this member may pay alone per period, in the mint's smallest units. */
  maxPerPeriod: bigint;
  period: LimitPeriod;
}

export interface GroupPolicies {
  /** One per member, in the order the members were given. */
  limits: PublicKey[];
  /** Any two members, for whatever a single limit does not cover. */
  shared: PublicKey;
}

/**
 * Policy seeds are handed out in sequence by the program, so a fresh group's
 * policies sit at 1..n for the members' limits, then the shared policy.
 */
export function groupPolicySeeds(memberCount: number) {
  return {
    limits: Array.from({ length: memberCount }, (_, i) => BigInt(i + 1)),
    shared: BigInt(memberCount + 1),
  };
}

export function deriveGroupPolicies(
  settings: PublicKey,
  memberCount: number,
): GroupPolicies {
  const seeds = groupPolicySeeds(memberCount);
  return {
    limits: seeds.limits.map((seed) => derivePolicyAddress(settings, seed)),
    shared: derivePolicyAddress(settings, seeds.shared),
  };
}

export function assertGroupMembers(members: readonly GroupMemberTerms[]): void {
  if (
    members.length < GROUP_MIN_MEMBERS ||
    members.length > GROUP_MAX_MEMBERS
  ) {
    throw new InvalidGroupError(
      `a group takes ${GROUP_MIN_MEMBERS} to ${GROUP_MAX_MEMBERS} members, got ${members.length}`,
    );
  }
  const keys = new Set(members.map((m) => m.signer.toBase58()));
  if (keys.size !== members.length) {
    throw new InvalidGroupError("member signers must be distinct");
  }
  for (const member of members) {
    if (member.maxPerPeriod < 0n) {
      throw new InvalidGroupError("a member limit cannot be negative");
    }
  }
}

export interface CreateGroupParams {
  /** The member creating the group. Its only signer until provisioning ends. */
  creator: PublicKey;
  /** Pays rent and the creation fee. Not a signer on the group. */
  feePayer: PublicKey;
  treasury: PublicKey;
  settingsSeed: bigint;
}

/**
 * Creates the group with the creator as its only signer, at a threshold of one
 * and no time lock, so the creator alone can provision it next.
 *
 * Nobody else holds a key yet and the group holds no money, so the creator can
 * do nothing in this state that provisioning does not then fix. The other
 * members, the threshold of two and the time lock arrive together in the
 * provisioning change.
 */
export function buildCreateGroup({
  creator,
  feePayer,
  treasury,
  settingsSeed,
}: CreateGroupParams): {
  instruction: TransactionInstruction;
  addresses: AccountAddresses;
} {
  const addresses = deriveAccountAddresses(settingsSeed);
  return {
    addresses,
    instruction: instructions.createSmartAccount({
      treasury,
      creator: feePayer,
      settings: addresses.settings,
      settingsAuthority: null,
      threshold: 1,
      signers: [{ key: creator, permissions: Permissions.all() }],
      timeLock: 0,
      rentCollector: null,
    }),
  };
}

export interface ProvisionGroupParams {
  addresses: AccountAddresses;
  /** Members in order, the creator first. */
  members: GroupMemberTerms[];
  mint: PublicKey;
  feePayer: PublicKey;
  timeLockSeconds: number;
}

/**
 * The settings changes that turn a freshly created group into its final
 * shape: a spending limit per member and the shared policy, then every other
 * member as a signer with a threshold of two and the time lock, last and
 * together. The creator signs each step alone, which the
 * threshold of one still allows, so no other member holds a key until every
 * policy is in place.
 */
export function buildProvisionGroup({
  addresses,
  members,
  mint,
  feePayer,
  timeLockSeconds,
}: ProvisionGroupParams): {
  /** Separate transactions, in order, each signed by the creator alone. */
  steps: TransactionInstruction[];
  policies: GroupPolicies;
} {
  assertGroupMembers(members);
  const [creator, ...others] = members;
  const policies = deriveGroupPolicies(addresses.settings, members.length);
  const policySteps = chunk(
    groupPolicyCreates(addresses.settings, members, mint),
    POLICIES_PER_STEP,
  ).map((batch) =>
    settingsStep(
      addresses,
      creator!.signer,
      feePayer,
      batch.map((b) => b.action),
      batch.map((b) => b.policy),
    ),
  );
  const closing = settingsStep(
    addresses,
    creator!.signer,
    feePayer,
    [
      ...others.map(
        (member): generated.SettingsAction => ({
          __kind: "AddSigner",
          newSigner: { key: member.signer, permissions: Permissions.all() },
        }),
      ),
      { __kind: "ChangeThreshold", newThreshold: GROUP_THRESHOLD },
      { __kind: "SetTimeLock", newTimeLock: timeLockSeconds },
    ],
    [],
  );
  return { policies, steps: [...policySteps, closing] };
}

export type GroupPolicyCreate = Extract<
  generated.SettingsAction,
  { __kind: "PolicyCreate" }
>;

/** Every policy provisioning creates, each with the action that creates it. */
export function groupPolicyCreates(
  settings: PublicKey,
  members: readonly GroupMemberTerms[],
  mint: PublicKey,
): { policy: PublicKey; action: GroupPolicyCreate }[] {
  const seeds = groupPolicySeeds(members.length);
  const policies = deriveGroupPolicies(settings, members.length);
  return [
    ...members.map((member, i) => ({
      action: memberLimitAction(seeds.limits[i]!, member, mint),
      policy: policies.limits[i]!,
    })),
    {
      action: {
        __kind: "PolicyCreate",
        seed: seeds.shared,
        policyCreationPayload: sharedPayload(mint),
        signers: members.map((m) => ({
          key: m.signer,
          permissions: Permissions.all(),
        })),
        threshold: GROUP_THRESHOLD,
        timeLock: 0,
        startTimestamp: null,
        expirationArgs: null,
      },
      policy: policies.shared,
    },
  ];
}

/**
 * How many policies one provisioning transaction creates. Each creation
 * reallocates the Settings, and past three in one instruction the program
 * runs out of heap.
 */
const POLICIES_PER_STEP = 3;

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size)
    out.push(items.slice(i, i + size));
  return out;
}

function settingsStep(
  addresses: AccountAddresses,
  creator: PublicKey,
  feePayer: PublicKey,
  actions: generated.SettingsAction[],
  policies: PublicKey[],
): TransactionInstruction {
  return instructions.executeSettingsTransactionSync({
    settingsPda: addresses.settings,
    signers: [creator],
    actions,
    feePayer,
    remainingAccounts: policies.map((pubkey) => ({
      pubkey,
      isSigner: false,
      isWritable: true,
    })),
  });
}

function memberLimitAction(
  seed: bigint,
  member: GroupMemberTerms,
  mint: PublicKey,
): GroupPolicyCreate {
  return {
    __kind: "PolicyCreate",
    seed,
    policyCreationPayload: {
      __kind: "SpendingLimit",
      fields: [
        {
          mint,
          sourceAccountIndex: ACCOUNT_INDEX,
          timeConstraints: {
            start: 0,
            expiration: null,
            period: { __kind: member.period },
            accumulateUnused: false,
          },
          quantityConstraints: {
            maxPerPeriod: member.maxPerPeriod,
            maxPerUse: member.maxPerPeriod,
            enforceExactQuantity: false,
          },
          usageState: null,
          destinations: [],
        },
      ],
    },
    signers: [{ key: member.signer, permissions: Permissions.all() }],
    threshold: 1,
    timeLock: 0,
    startTimestamp: null,
    expirationArgs: null,
  };
}

/**
 * Two approvals move the group's dollars and do nothing else. Any other token
 * instruction, a delegate or a new owner above all, would outlive the
 * approval that let it through and the limits with it.
 */
function sharedPayload(mint: PublicKey): generated.PolicyCreationPayload {
  return {
    __kind: "ProgramInteraction",
    fields: [
      {
        accountIndex: ACCOUNT_INDEX,
        instructionsConstraints: GROUP_SHARED_PROGRAMS.map((programId) => ({
          programId,
          accountConstraints: [
            {
              accountIndex: 1,
              accountConstraint: { __kind: "Pubkey", fields: [[mint]] },
              owner: null,
            },
          ],
          dataConstraints: [
            {
              dataOffset: 0,
              dataValue: { __kind: "U8", fields: [TRANSFER_CHECKED] },
              operator: 0,
            },
          ],
        })),
        preHook: null,
        postHook: null,
        spendingLimits: [],
      },
    ],
  };
}

export interface GroupLeaveParams {
  addresses: AccountAddresses;
  /** Who is in the group now, the leaver included. */
  members: readonly PublicKey[];
  leaver: PublicKey;
  /**
   * The seed of the leaver's own limit and of the shared policy. Both were
   * fixed when the group was made and do not move when members leave.
   */
  leaverSeed: bigint;
  sharedSeed: bigint;
  /** The dollars the shared policy may move, as when the group was made. */
  mint: PublicKey;
}

/**
 * What leaving changes, as one settings change: the leaver's key and own
 * limit go, and the shared policy keeps the rest of the members at two
 * approvals. The money stays where it is.
 */
export function groupLeaveActions({
  addresses,
  members,
  leaver,
  leaverSeed,
  sharedSeed,
  mint,
}: GroupLeaveParams): generated.SettingsAction[] {
  const staying = members.filter((m) => !m.equals(leaver));
  if (staying.length === members.length)
    throw new InvalidGroupError("the leaver is not a member");
  if (staying.length < GROUP_THRESHOLD)
    throw new InvalidGroupError(
      `a group keeps at least ${GROUP_THRESHOLD} members`,
    );
  // The update goes before the removal: the program fails its balance check
  // when it resizes a policy after closing another in the same change.
  return [
    { __kind: "RemoveSigner", oldSigner: leaver },
    {
      __kind: "PolicyUpdate",
      policy: derivePolicyAddress(addresses.settings, sharedSeed),
      signers: staying.map((key) => ({ key, permissions: Permissions.all() })),
      threshold: GROUP_THRESHOLD,
      timeLock: 0,
      policyUpdatePayload: sharedPayload(mint),
      expirationArgs: null,
    },
    {
      __kind: "PolicyRemove",
      policy: derivePolicyAddress(addresses.settings, leaverSeed),
    },
  ];
}

/**
 * The leaver's request: the change itself, its proposal, and the leaver's
 * own approval. One more member's approval and the Settings time lock stand
 * between it and taking effect.
 */
export function buildLeaveGroup(
  params: GroupLeaveParams & {
    /** The Settings' own `transactionIndex`, plus one. */
    transactionIndex: bigint;
    rentPayer: PublicKey;
  },
): TransactionInstruction[] {
  const { addresses, leaver, transactionIndex, rentPayer } = params;
  return [
    instructions.createSettingsTransaction({
      settingsPda: addresses.settings,
      transactionIndex,
      creator: leaver,
      rentPayer,
      actions: groupLeaveActions(params),
    }),
    instructions.createProposal({
      settingsPda: addresses.settings,
      transactionIndex,
      creator: leaver,
      rentPayer,
    }),
    instructions.approveProposal({
      settingsPda: addresses.settings,
      transactionIndex,
      signer: leaver,
    }),
  ];
}

/** Another member's confirmation that someone may leave. */
export function buildConfirmLeave({
  addresses,
  transactionIndex,
  signer,
}: {
  addresses: AccountAddresses;
  transactionIndex: bigint;
  signer: PublicKey;
}): TransactionInstruction {
  return instructions.approveProposal({
    settingsPda: addresses.settings,
    transactionIndex,
    signer,
  });
}

/**
 * Carries out a confirmed leave once the time lock has run, and returns the
 * rent of the change's accounts and of the leaver's limit to `rentCollector`.
 * Any member still in the group may sign it.
 */
export function buildFinishLeave({
  addresses,
  transactionIndex,
  signer,
  leaverSeed,
  sharedSeed,
  rentCollector,
}: {
  addresses: AccountAddresses;
  transactionIndex: bigint;
  signer: PublicKey;
  leaverSeed: bigint;
  sharedSeed: bigint;
  rentCollector: PublicKey;
}): TransactionInstruction[] {
  return [
    instructions.executeSettingsTransaction({
      settingsPda: addresses.settings,
      transactionIndex,
      signer,
      rentPayer: rentCollector,
      policies: [
        derivePolicyAddress(addresses.settings, sharedSeed),
        derivePolicyAddress(addresses.settings, leaverSeed),
      ],
    }),
    buildCloseSettingsChange({
      settings: addresses.settings,
      transactionIndex,
      proposalRentCollector: rentCollector,
      transactionRentCollector: rentCollector,
    }),
  ];
}

export interface ProposeGroupPaymentParams {
  addresses: AccountAddresses;
  policy: PublicKey;
  /** The shared policy's own `transactionIndex`, plus one. */
  transactionIndex: bigint;
  proposer: PublicKey;
  rentPayer: PublicKey;
  /** Inner instructions, each to a program on {@link GROUP_SHARED_PROGRAMS}. */
  transfers: TransactionInstruction[];
}

/**
 * Proposes a payment under the shared policy and casts the proposer's own
 * approval, so it waits for exactly one more member. The proposal is an
 * account any member's phone can read, which is what lets a second member
 * approve later from anywhere.
 */
export function buildProposeGroupPayment({
  addresses,
  policy,
  transactionIndex,
  proposer,
  rentPayer,
  transfers,
}: ProposeGroupPaymentParams): TransactionInstruction[] {
  const transactionMessageBytes = groupPaymentMessage(addresses, transfers);
  return [
    instructions.createPolicyTransaction({
      policy,
      transactionIndex,
      creator: proposer,
      rentPayer,
      accountIndex: ACCOUNT_INDEX,
      policyPayload: {
        __kind: "ProgramInteraction",
        fields: [
          {
            instructionConstraintIndices: Uint8Array.from(
              transfers.map((ix) => sharedConstraintIndex(ix.programId)),
            ),
            transactionPayload: {
              __kind: "AsyncTransaction",
              fields: [
                {
                  accountIndex: ACCOUNT_INDEX,
                  ephemeralSigners: 0,
                  transactionMessage: transactionMessageBytes,
                  memo: null,
                },
              ],
            },
          },
        ],
      },
    }),
    instructions.createProposal({
      settingsPda: policy,
      transactionIndex,
      creator: proposer,
      rentPayer,
    }),
    instructions.approveProposal({
      settingsPda: policy,
      transactionIndex,
      signer: proposer,
    }),
  ];
}

/**
 * The inner message a payment proposal stores, byte for byte. A phone asked
 * to approve a payment compares this, rebuilt from what it shows, with what
 * the proposal account actually holds.
 */
export function groupPaymentMessage(
  addresses: AccountAddresses,
  transfers: TransactionInstruction[],
): Uint8Array {
  return utils.transactionMessageToMultisigTransactionMessageBytes({
    message: new TransactionMessage({
      payerKey: addresses.vault,
      recentBlockhash: PublicKey.default.toBase58(),
      instructions: transfers,
    }),
    addressLookupTableAccounts: [],
    smartAccountPda: addresses.vault,
  }).transactionMessageBytes;
}

/** One USDC transfer out of the group's token account. */
export function groupPaymentTransfers({
  addresses,
  mint,
  tokenProgram,
  decimals,
  amount,
  destination,
}: {
  addresses: AccountAddresses;
  mint: PublicKey;
  tokenProgram: PublicKey;
  decimals: number;
  amount: bigint;
  /** The recipient's wallet; the transfer credits its associated account. */
  destination: PublicKey;
}): TransactionInstruction[] {
  return [
    transferChecked({
      source: associatedTokenAddress(addresses.vault, mint, tokenProgram),
      mint,
      destination: associatedTokenAddress(destination, mint, tokenProgram),
      authority: addresses.vault,
      amount,
      decimals,
      tokenProgram,
    }),
  ];
}

export function deriveGroupPaymentAddress(
  policy: PublicKey,
  transactionIndex: bigint,
): PublicKey {
  return getTransactionPda({ settingsPda: policy, transactionIndex })[0];
}

/**
 * The inner message stored in a payment proposal account, or null when the
 * account is not an async payment under a policy.
 */
export function readGroupPaymentMessage(
  info: AccountInfo<Buffer>,
): Uint8Array | null {
  try {
    const [transaction] = accounts.Transaction.fromAccountInfo(info);
    const payload = transaction.payload;
    if (payload.__kind !== "PolicyPayload") return null;
    const policy = payload.fields[0].payload;
    if (policy.__kind !== "ProgramInteraction") return null;
    const inner = policy.fields[0].transactionPayload;
    if (inner.__kind !== "AsyncTransaction") return null;
    return Uint8Array.from(inner.fields[0].transactionMessage);
  } catch {
    return null;
  }
}

function sharedConstraintIndex(programId: PublicKey): number {
  const index = GROUP_SHARED_PROGRAMS.findIndex((p) => p.equals(programId));
  if (index < 0) {
    throw new InvalidGroupError(
      `${programId.toBase58()} is not a program a group pays through`,
    );
  }
  return index;
}

/**
 * The second approval and the execution in one instruction list, so the
 * member who approves also sends it.
 */
export function buildApproveGroupPayment({
  addresses,
  policy,
  transactionIndex,
  approver,
  transfers,
}: {
  addresses: AccountAddresses;
  policy: PublicKey;
  transactionIndex: bigint;
  approver: PublicKey;
  transfers: TransactionInstruction[];
}): TransactionInstruction[] {
  return [
    instructions.approveProposal({
      settingsPda: policy,
      transactionIndex,
      signer: approver,
    }),
    instructions.executePolicyTransaction({
      policy,
      transactionIndex,
      signer: approver,
      anchorRemainingAccounts: paymentAccounts(addresses, transfers),
    }),
  ];
}

export function buildDeclineGroupPayment({
  policy,
  transactionIndex,
  signer,
}: {
  policy: PublicKey;
  transactionIndex: bigint;
  signer: PublicKey;
}): TransactionInstruction {
  return instructions.rejectProposal({
    settingsPda: policy,
    transactionIndex,
    signer,
  });
}

/** Returns the rent of a finished or declined payment to whoever paid it. */
export function buildCloseGroupPayment({
  policy,
  transactionIndex,
  rentCollector,
}: {
  policy: PublicKey;
  transactionIndex: bigint;
  rentCollector: PublicKey;
}): TransactionInstruction {
  return instructions.closeTransaction({
    settingsPda: policy,
    transactionIndex,
    transactionRentCollector: rentCollector,
  });
}

/** What a landed transaction did to the payment `proposal` belongs to. */
export function groupPaymentSteps(
  message: VersionedMessage,
  loaded: LoadedAddresses | undefined,
  proposal: PublicKey,
): { executed: boolean; closed: boolean } {
  const keys = message.getAccountKeys({ accountKeysFromLookups: loaded });
  // Anyone can hand an instruction more accounts than it uses, so only the
  // proposal it acts on counts: the second account of both.
  const ran = (discriminator: number[]) =>
    message.compiledInstructions.some(
      (ix) =>
        keys.get(ix.programIdIndex)?.equals(PROGRAM_ID) &&
        keys.get(ix.accountKeyIndexes[1] ?? -1)?.equals(proposal) &&
        discriminator.every((byte, i) => ix.data[i] === byte),
    );
  return {
    executed: ran(generated.executeTransactionInstructionDiscriminator),
    closed: ran(generated.closeTransactionInstructionDiscriminator),
  };
}

/**
 * The accounts an async payment executes against: the inner message's keys in
 * the order it was compiled, with the vault never marked a signer because the
 * program signs for it.
 */
function paymentAccounts(
  addresses: AccountAddresses,
  transfers: TransactionInstruction[],
): AccountMeta[] {
  const message = new TransactionMessage({
    payerKey: addresses.vault,
    recentBlockhash: PublicKey.default.toBase58(),
    instructions: transfers,
  }).compileToV0Message();
  const keys = message.staticAccountKeys;
  const {
    numRequiredSignatures,
    numReadonlySignedAccounts,
    numReadonlyUnsignedAccounts,
  } = message.header;
  return keys.map((pubkey, i) => {
    const isSigner = i < numRequiredSignatures;
    const isWritable = isSigner
      ? i < numRequiredSignatures - numReadonlySignedAccounts
      : i < keys.length - numReadonlyUnsignedAccounts;
    return {
      pubkey,
      isSigner: isSigner && !pubkey.equals(addresses.vault),
      isWritable,
    };
  });
}
