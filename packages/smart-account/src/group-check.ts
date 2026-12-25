import { PublicKey, type AccountInfo } from "@solana/web3.js";
import { accounts, PROGRAM_ID, types } from "@sqds/smart-account";
import type { generated } from "@sqds/smart-account";

import {
  GROUP_THRESHOLD,
  groupPolicyCreates,
  type GroupPolicyCreate,
} from "./group.js";

import { deriveVaultAddress } from "./describe.js";
import { TOKEN_PROGRAM_ID } from "./programs.js";
import { associatedTokenAddress } from "./spend.js";

const { Permissions } = types;

/** What the chain holds for one group. */
export interface GroupAccounts {
  settings: AccountInfo<Buffer> | null;
  /**
   * Every account of the program whose first field names the group's
   * settings: its policies, and any transaction, proposal, buffer or legacy
   * spending limit anyone made for it.
   */
  attached: { address: PublicKey; info: AccountInfo<Buffer> }[];
  /** The token account the group's money is kept in, once it exists. */
  cash: AccountInfo<Buffer> | null;
}

export interface GroupAccountTerms {
  settings: PublicKey;
  /** In policy order, the creator first. */
  signers: PublicKey[];
  /** What each member may pay alone per day, in the mint's smallest units. */
  dailyLimit: bigint;
  mint: PublicKey;
  timeLockSeconds: number;
}

/**
 * Why a group's accounts are not exactly what provisioning makes, or null when
 * they are. Until its other members are added the creator is the group's only
 * signer and could write policies, signers or pre-approved transactions of
 * their own, which setup would then skip over or build on. `membersAdded`
 * says whether the closing step, which adds them, should have landed.
 */
export function checkGroupAccounts(
  read: GroupAccounts,
  terms: GroupAccountTerms,
  membersAdded: boolean,
): string | null {
  const creates = groupPolicyCreates(
    terms.settings,
    terms.signers.map((signer) => ({
      signer,
      maxPerPeriod: terms.dailyLimit,
      period: "Daily" as const,
    })),
    terms.mint,
  );
  const problem = checkSettings(read.settings, terms, creates, membersAdded);
  if (problem) return problem;

  const expected = new Map(creates.map((c) => [c.policy.toBase58(), c.action]));
  if (read.attached.length !== expected.size)
    return "The group holds accounts setup did not create";
  for (const { address, info } of read.attached) {
    const action = expected.get(address.toBase58());
    if (!action) return "The group holds accounts setup did not create";
    if (!samePolicy(info, action, terms.settings))
      return `Policy ${address.toBase58()} is not the one setup creates`;
  }
  return checkCash(read.cash, terms);
}

/** Where a group keeps its money in `mint`. */
export function groupCashAddress(settings: PublicKey, mint: PublicKey) {
  return associatedTokenAddress(
    deriveVaultAddress(settings),
    mint,
    TOKEN_PROGRAM_ID,
  );
}

/**
 * A delegate or a new owner set while the creator was the only signer lives
 * on the token account, so it outlasts the group's own rules and could take
 * the money without any member's approval.
 */
function checkCash(
  info: AccountInfo<Buffer> | null,
  terms: GroupAccountTerms,
): string | null {
  if (!info || (info.data.length === 0 && !info.owner.equals(TOKEN_PROGRAM_ID)))
    return null;
  const { data } = info;
  if (!info.owner.equals(TOKEN_PROGRAM_ID) || data.length !== 165)
    return "The group's money account could not be read";
  const key = (offset: number) =>
    new PublicKey(data.subarray(offset, offset + 32));
  if (
    !key(0).equals(terms.mint) ||
    !key(32).equals(deriveVaultAddress(terms.settings))
  )
    return "The group does not own its money account";
  const delegate = data.readUInt32LE(72);
  const delegated = data.readBigUInt64LE(121);
  const closeAuthority = data.readUInt32LE(129);
  if (delegate !== 0 || delegated !== 0n || closeAuthority !== 0)
    return "Someone outside the group can use its money account";
  return null;
}

function checkSettings(
  info: AccountInfo<Buffer> | null,
  terms: GroupAccountTerms,
  creates: readonly unknown[],
  membersAdded: boolean,
): string | null {
  if (!info?.owner.equals(PROGRAM_ID))
    return "The group's settings are missing";
  let settings: accounts.Settings;
  try {
    [settings] = accounts.Settings.fromAccountInfo(info);
  } catch {
    return "The group's settings could not be read";
  }
  const signers = membersAdded ? terms.signers : terms.signers.slice(0, 1);
  const keys = settings.signers.map((s) => s.key.toBase58()).sort();
  const wanted = signers.map((k) => k.toBase58()).sort();
  if (
    keys.join() !== wanted.join() ||
    settings.signers.some((s) => s.permissions.mask !== Permissions.all().mask)
  )
    return "The group's signers are not its members";
  if (
    settings.threshold !== (membersAdded ? GROUP_THRESHOLD : 1) ||
    settings.timeLock !== (membersAdded ? terms.timeLockSeconds : 0)
  )
    return "The group's approvals are not the ones setup sets";
  // An Account nobody controls from outside keeps the empty key in both.
  if (
    !settings.settingsAuthority.equals(PublicKey.default) ||
    !(settings.archivalAuthority ?? PublicKey.default).equals(PublicKey.default)
  )
    return "Someone outside the group can change it";
  if (
    settings.policySeed === null ||
    BigInt(settings.policySeed.toString()) !== BigInt(creates.length)
  )
    return "The group holds policies setup did not create";
  return null;
}

/**
 * Whether a policy account holds exactly what `action` creates. Only what the
 * program sets itself or moves with use is taken from the account: its bump,
 * counters, start, rent collector and what is left of a limit today, which may
 * never exceed the limit.
 */
function samePolicy(
  info: AccountInfo<Buffer>,
  action: GroupPolicyCreate,
  settings: PublicKey,
): boolean {
  if (!info.owner.equals(PROGRAM_ID)) return false;
  let actual: accounts.Policy;
  try {
    [actual] = accounts.Policy.fromAccountInfo(info);
  } catch {
    return false;
  }
  const policyState = stateOf(action.policyCreationPayload, actual.policyState);
  if (!policyState) return false;
  const [bytes] = accounts.Policy.fromArgs({
    settings,
    seed: action.seed,
    bump: actual.bump,
    transactionIndex: actual.transactionIndex,
    staleTransactionIndex: actual.staleTransactionIndex,
    // The program keeps a policy's signers sorted by key.
    signers: [...action.signers].sort((a, b) =>
      Buffer.compare(a.key.toBuffer(), b.key.toBuffer()),
    ),
    threshold: action.threshold,
    timeLock: action.timeLock,
    policyState,
    start: actual.start,
    expiration: null,
    rentCollector: actual.rentCollector,
  }).serialize();
  return (
    info.data.subarray(0, bytes.length).equals(bytes) &&
    info.data.subarray(bytes.length).every((byte) => byte === 0)
  );
}

function stateOf(
  payload: generated.PolicyCreationPayload,
  actual: generated.PolicyState,
): generated.PolicyState | null {
  if (payload.__kind === "ProgramInteraction") {
    const [want] = payload.fields;
    if (want.spendingLimits.length) return null;
    return {
      __kind: "ProgramInteraction",
      fields: [{ ...want, spendingLimits: [] }],
    };
  }
  if (payload.__kind !== "SpendingLimit" || actual.__kind !== "SpendingLimit")
    return null;
  const [want] = payload.fields;
  const [{ spendingLimit: have }] = actual.fields;
  if (
    BigInt(have.usage.remainingInPeriod.toString()) >
    BigInt(want.quantityConstraints.maxPerPeriod.toString())
  )
    return null;
  return {
    __kind: "SpendingLimit",
    fields: [
      {
        sourceAccountIndex: want.sourceAccountIndex,
        destinations: want.destinations,
        spendingLimit: {
          mint: want.mint,
          timeConstraints: {
            ...want.timeConstraints,
            start: have.timeConstraints.start,
          },
          quantityConstraints: want.quantityConstraints,
          usage: have.usage,
        },
      },
    ],
  };
}
