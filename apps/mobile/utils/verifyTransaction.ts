import {
  readTransaction,
  ABOVE_LIMIT_PROGRAM_ALLOWLIST,
  associatedTokenAddress,
  buildSetTimeLock,
  derivePolicyAddress,
  deriveProposalAddress,
  describeTransaction,
  maxScheduledTransferFee,
  NEW_RECIPIENT_FEE_RAW,
  PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  type PolicyTerms,
  type SettingsChangeAction,
  type HeldCheckoutSwapPolicy,
  type StagedSettingsChange,
  type TransactionDescription,
  type Vote,
} from "@prydd/smart-account";
import {
  type AddressLookupTableAccount,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { Buffer } from "buffer";

import { getUsdcMint } from "@/utils/cluster";
import { WRAPPED_SOL_MINT } from "@/utils/swap";

/**
 * What the backend built has to match what the Consumer was shown. The Account
 * needs two signatures to move money, and both of them are asked for on this
 * phone, so a backend that returned a different transaction would be signed
 * without either of them ever disagreeing. Reading the message back is the only
 * thing standing between the Consumer and a payload they never saw.
 */
export class TransactionMismatchError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(`the request did not match what was shown: ${reason}`);
    this.name = "TransactionMismatchError";
    this.reason = reason;
  }
}

export interface ExpectedSpend {
  /** The Account the money leaves. */
  vault: string;
  destination: string;
  mint: string;
  /** In the mint's smallest units, as the amount the Consumer confirmed. */
  amountRaw: string;
  /** Shown to the Consumer and paid on top of `amountRaw`. */
  feeRaw?: string;
}

/**
 * A Merchant Payment: exactly the amount on the card, in that currency, out of
 * this Account, into the USDC account of the wallet the store publishes on its
 * own site, and nothing else.
 */
export interface ExpectedPayment {
  vault: string;
  mint: string;
  amountRaw: string;
  payoutWallet: string;
}

/** The Account's two phone-held keys, as they stand once a change lands. */
export interface AccountSigners {
  primary: string;
  approval: string;
}

/**
 * The actions a settings change is allowed to carry. Anything the message
 * holds beyond this is a mismatch, which is what keeps a rotation from also
 * quietly moving a signer nobody named.
 */
export interface ExpectedSettings {
  vault: string;
  /**
   * The only keys a spending rule may name, and the keys an unnamed removal
   * may not take. A rule that named any other key, the recovery key included,
   * would let that key spend.
   */
  signers: AccountSigners;
  /** The permission mask a key this change adds must carry. Required to add one. */
  addSignerPermissions?: number;
  /**
   * The proposal this step belongs to. When given, a proposal or a vote for
   * any other index is refused, which is what stops an approval meant for one
   * change from landing on another.
   */
  transactionIndex?: string;
  /** The keys this change may add, when the caller knows them by name. */
  addSigners?: string[];
  /** The keys this change may remove, when the caller knows them by name. */
  removeSigners?: string[];
  /**
   * How many additions to allow when the step does not name the key, as
   * adding a recovery key does not. Ignored when `addSigners` is given.
   */
  maxAddSigners?: number;
  maxRemoveSigners?: number;
  setTimeLockSeconds?: number;
  /** How many policies the change may create, as setting an Account up creates two. */
  policyCreates?: number;
  /** How many rules the change may rewrite, as moving a signer rewrites the rules naming it. */
  policyUpdates?: number;
  /**
   * How many rules the change may take away, as removing the spending limit
   * takes away the rule that carries it. Zero unless the caller asks for it,
   * because a rule removed is a rule that stops holding anything back.
   */
  policyRemovals?: number;
  changeThreshold?: number;
  /**
   * Allows one more policy creation beside `policyCreates`, and only of the
   * checkout-swap rule pinned to these keys. Absent, that rule is refused.
   */
  checkoutSwap?: ExpectedCheckoutSwap;
  /**
   * Allows one rewrite of the checkout-swap rule, and only one that moves it
   * to `signers.primary` beside this guard with its pinned terms unchanged.
   */
  checkoutSwapMove?: ExpectedCheckoutSwap;
  /**
   * The checkout-swap rule the move replaces, as this phone read it from the
   * chain, or null when what is there is not one. The move's own terms only
   * say what the rule becomes.
   */
  heldCheckoutRule?: HeldCheckoutSwapPolicy | null;
  /**
   * The change that moves the checkout-swap rule, executed just before
   * `transactionIndex` in the same message. The move as read from the chain
   * must be the one `checkoutSwapMove` allows.
   */
  pairedMove?: {
    transactionIndex: string;
    staged: StagedSettingsChange | null;
  };
}

/**
 * The checkout-swap rule this build of the app will agree to: the passkey and
 * Prydd's guard key together, paying out only USDC and only into Prydd's
 * settlement account.
 */
export interface ExpectedCheckoutSwap {
  guard: string;
  /** The owner of Prydd's settlement account, whose USDC account is the only payee. */
  settlementOwner: string;
  usdcMint: string;
}

/**
 * The checkout-swap rule as this build was configured, or null when it was
 * not, in which case setting up an Account refuses any such rule.
 */
export function checkoutSwapConfig(): ExpectedCheckoutSwap | null {
  const guard = process.env.EXPO_PUBLIC_CHECKOUT_GUARD_ADDRESS;
  const settlementOwner = process.env.EXPO_PUBLIC_CHECKOUT_SETTLEMENT_OWNER;
  if (!guard || !settlementOwner) return null;
  try {
    return {
      guard: new PublicKey(guard).toBase58(),
      settlementOwner: new PublicKey(settlementOwner).toBase58(),
      usdcMint: getUsdcMint(),
    };
  } catch {
    return null;
  }
}

/** Where signup puts the checkout-swap rule, as for the above-limit rule. */
const CHECKOUT_SWAP_POLICY_SEED = 3n;

interface Budget {
  policyCreates: number;
  policyUpdates: number;
  policyRemovals: number;
  addSigners: number;
  removeSigners: number;
  checkoutSwapCreates: number;
  checkoutSwapMoves: number;
}

function describe(
  base64: string,
  vault: string,
  lookupTables?: readonly AddressLookupTableAccount[],
  maxFee?: bigint
): TransactionDescription {
  return describeTransaction(base64, {
    addresses: { vault: new PublicKey(vault) },
    lookupTables,
    maxFee,
  });
}

/**
 * A token transfer into an account that already exists names only that
 * account, not its owner. It still pays the recipient when it is their
 * associated token account, under either token program.
 */
function paysRecipient(
  description: Extract<TransactionDescription, { kind: "spend" }>,
  recipient: string
): boolean {
  if (description.destination) {
    return description.destination.toBase58() === recipient;
  }
  const { destinationTokenAccount: paidInto, mint } = description;
  if (!paidInto || mint === "SOL") return false;
  const owner = new PublicKey(recipient);
  return [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].some((program) =>
    paidInto.equals(associatedTokenAddress(owner, mint, program))
  );
}

/**
 * Returns the reason a prepared Spend does not match, or null when it does.
 * Pure, so the call sites can report and refuse in whatever way suits them.
 */
export function checkSpend(
  base64: string,
  expected: ExpectedSpend
): string | null {
  const fee = BigInt(expected.feeRaw ?? "0");
  if (expected.mint === getUsdcMint() && fee > NEW_RECIPIENT_FEE_RAW) {
    return "it charges too much for a new recipient";
  }
  let description: TransactionDescription;
  try {
    description = describe(
      base64,
      expected.vault,
      undefined,
      fee > 0n ? fee : undefined
    );
  } catch (err) {
    return `it could not be read (${(err as Error).message})`;
  }

  if (description.kind !== "spend") {
    return description.kind === "unknown"
      ? `it is not a payment (${description.reason})`
      : `it is not a payment (${description.kind})`;
  }
  // A nonce keeps the signature good forever, which only a schedule asks for.
  if (description.durableNonce) {
    return "it could be sent at any later time";
  }
  return spendMismatch(description, expected);
}

function spendMismatch(
  description: Extract<TransactionDescription, { kind: "spend" }>,
  expected: ExpectedSpend
): string | null {
  if (description.vault.toBase58() !== expected.vault) {
    return "it moves money out of another account";
  }
  const mint = description.mint === "SOL" ? "SOL" : description.mint.toBase58();
  if (mint !== expected.mint) {
    return "it sends a different currency";
  }
  if (!paysRecipient(description, expected.destination)) {
    return "it pays someone else";
  }
  if (description.amount !== BigInt(expected.amountRaw)) {
    return "it sends a different amount";
  }
  if ((description.fee ?? 0n) !== BigInt(expected.feeRaw ?? 0)) {
    return "it charges a different fee";
  }
  return null;
}

export interface ExpectedScheduledRun extends ExpectedSpend {
  primarySigner: string;
  /** Prydd's own fee wallet. Null off mainnet, where it differs per setup. */
  feePayer: string | null;
  /** What this run also pays to open the recipient's account. */
  openingFeeRaw?: string;
}

/**
 * One payment of a schedule: the Spend the Consumer reviewed, held on a
 * durable nonce whose authority is the primary signer, so they can void it
 * alone. Every run of a schedule is checked with this before the one biometric
 * that approves them all.
 */
export function checkScheduledRun(
  base64: string,
  expected: ExpectedScheduledRun
): string | null {
  const openingFee = BigInt(expected.openingFeeRaw ?? "0");
  if (openingFee < 0n) return "its new recipient fee is negative";
  if (expected.mint === getUsdcMint() && openingFee > NEW_RECIPIENT_FEE_RAW) {
    return "it charges too much for a new recipient";
  }
  let description: TransactionDescription;
  try {
    description = describe(
      base64,
      expected.vault,
      undefined,
      maxScheduledTransferFee(BigInt(expected.amountRaw)) + openingFee
    );
  } catch (err) {
    return `it could not be read (${(err as Error).message})`;
  }
  if (description.kind !== "spend") {
    return description.kind === "unknown"
      ? `it is not a payment (${description.reason})`
      : `it is not a payment (${description.kind})`;
  }
  if (!description.durableNonce) return "it is not a scheduled payment";
  if (
    description.durableNonce.authority.toBase58() !== expected.primarySigner
  ) {
    return "someone else could cancel it";
  }
  // The fee and the nonce's rent both go to whoever pays for the transaction.
  const payer = readTransaction(Buffer.from(base64, "base64")).message
    .staticAccountKeys[0];
  if (expected.feePayer && payer?.toBase58() !== expected.feePayer) {
    return "it pays the fee to someone else";
  }
  return spendMismatch(description, {
    ...expected,
    feeRaw: (BigInt(expected.feeRaw ?? "0") + openingFee).toString(),
  });
}

/**
 * Checks a whole batch before either key signs any of it. The number of
 * payments is part of what was reviewed: every one could be right on its own
 * and still add up to more than the Consumer agreed to.
 */
export function checkScheduledBatch(
  runs: {
    id: string;
    unsignedTxBase64: string;
    openingFeeRaw?: string | null;
  }[],
  count: number,
  expected: Omit<ExpectedScheduledRun, "openingFeeRaw">
): string | null {
  if (runs.length !== count) {
    return `there are ${runs.length} payments, not ${count}`;
  }
  if (runs.slice(1).some((run) => BigInt(run.openingFeeRaw ?? "0") !== 0n)) {
    return "it charges for a new recipient more than once";
  }
  const nonces = new Set<string>();
  for (const run of runs) {
    const mismatch = checkScheduledRun(run.unsignedTxBase64, {
      ...expected,
      openingFeeRaw: run.openingFeeRaw ?? "0",
    });
    if (mismatch) return mismatch;
    nonces.add(nonceOf(run.unsignedTxBase64));
  }
  if (nonces.size !== count || new Set(runs.map((r) => r.id)).size !== count) {
    return "the same payment is in it twice";
  }
  return null;
}

/** The nonce account a scheduled payment advances, its first instruction. */
function nonceOf(base64: string): string {
  const { message } = readTransaction(Buffer.from(base64, "base64"));
  const account = message.compiledInstructions[0].accountKeyIndexes[0];
  return message.staticAccountKeys[account].toBase58();
}

/**
 * Cancelling a schedule: the primary signer closes one payment's nonce and
 * returns its rent to Prydd, and does nothing else.
 */
export function checkNonceClose(
  base64: string,
  vault: string,
  expected: Pick<ExpectedScheduledRun, "primarySigner" | "feePayer">
): string | null {
  const description = describe(base64, vault);
  if (description.kind !== "close-nonce") {
    return description.kind === "unknown"
      ? `it is not a cancellation (${description.reason})`
      : `it is not a cancellation (${description.kind})`;
  }
  if (description.authority.toBase58() !== expected.primarySigner) {
    return "it is signed for someone else";
  }
  if (expected.feePayer && description.to.toBase58() !== expected.feePayer) {
    return "it returns the rent to someone else";
  }
  return null;
}

/**
 * Returns the reason a prepared Merchant Payment does not match, or null when
 * it does.
 */
export function checkPayment(
  base64: string,
  expected: ExpectedPayment
): string | null {
  let description: TransactionDescription;
  try {
    description = describe(base64, expected.vault);
  } catch (err) {
    return `it could not be read (${(err as Error).message})`;
  }
  if (description.kind !== "spend") {
    return description.kind === "unknown"
      ? `it is not a payment (${description.reason})`
      : `it is not a payment (${description.kind})`;
  }
  if (description.durableNonce) {
    return "it could be sent at any later time";
  }
  if (description.vault.toBase58() !== expected.vault) {
    return "it moves money out of another account";
  }
  const mint = description.mint === "SOL" ? "SOL" : description.mint.toBase58();
  if (mint !== expected.mint) {
    return "it sends a different currency";
  }
  if (description.amount !== BigInt(expected.amountRaw)) {
    return "it sends a different amount";
  }
  if (
    description.destination &&
    description.destination.toBase58() !== expected.payoutWallet
  ) {
    return "it pays someone other than the store";
  }
  const storeAccount = associatedTokenAddress(
    new PublicKey(expected.payoutWallet),
    description.mint as PublicKey,
    TOKEN_PROGRAM_ID
  );
  if (!description.destinationTokenAccount?.equals(storeAccount)) {
    return "it pays someone other than the store";
  }
  return null;
}

export interface ExpectedSwap {
  /** The Account both sides of the swap belong to. */
  vault: string;
  /** The two keys that have to sign. A swap naming any other is not this Account's. */
  signers: string[];
  /** Mints as the quote named them, with native SOL as its wrapped mint. */
  inputMint: string;
  outputMint: string;
  amountInRaw: string;
  /** The price on screen, and how far short of it the swap may settle. */
  quotedAmountOutRaw: string;
  slippageBps: number;
  /**
   * Whether the vault already has a wrapped SOL account, as this phone read
   * it from the chain. A swap may hand the fee payer back the rent for that
   * account only when the fee payer is the one opening it.
   */
  wrappedSolAccountExists: boolean;
  /**
   * Part of what the swap receives, paid on in the same transaction, as a
   * sale for naira pays the payout partner. Absent when the swap pays no one.
   */
  payment?: { to: string; mint: string; amountRaw: string };
}

/**
 * Returns the reason a prepared swap does not match, or null when it does.
 *
 * The Account's policy lets its two keys run any route through the swap
 * program, so nothing on chain holds a swap to the price the Consumer saw.
 * This does: the pair, the amount paid, the price and the floor under it all
 * have to be the ones quoted.
 *
 * `lookupTables` are the tables the message names, read by this phone. A
 * route spans more accounts than a message can list inline.
 */
export function checkSwap(
  base64: string,
  expected: ExpectedSwap,
  lookupTables: readonly AddressLookupTableAccount[]
): string | null {
  let description: TransactionDescription;
  try {
    description = describe(base64, expected.vault, lookupTables);
  } catch (err) {
    return `it could not be read (${(err as Error).message})`;
  }

  if (description.kind !== "swap") {
    return description.kind === "unknown"
      ? `it is not a swap (${description.reason})`
      : `it is not a swap (${description.kind})`;
  }
  if (description.vault.toBase58() !== expected.vault) {
    return "it swaps out of another account";
  }
  const signers = description.signers.map((signer) => signer.toBase58());
  if (
    signers.length !== expected.signers.length ||
    !expected.signers.every((signer) => signers.includes(signer))
  ) {
    return "it is signed for by keys that are not this account's";
  }
  const named = (mint: PublicKey | "SOL") =>
    mint === "SOL" ? WRAPPED_SOL_MINT : mint.toBase58();
  // A swap that left the output wrapped would also name the wrapped mint, so
  // SOL is only SOL when the swap itself says it unwraps it.
  const isNative = (mint: string) => mint === WRAPPED_SOL_MINT;
  if (
    named(description.inputMint) !== expected.inputMint ||
    (description.inputMint === "SOL") !== isNative(expected.inputMint)
  ) {
    return "it pays with a different currency";
  }
  if (
    named(description.outputMint) !== expected.outputMint ||
    (description.outputMint === "SOL") !== isNative(expected.outputMint)
  ) {
    return "it buys a different currency";
  }
  if (description.amountIn !== BigInt(expected.amountInRaw)) {
    return "it pays a different amount";
  }
  if (description.quotedAmountOut !== BigInt(expected.quotedAmountOutRaw)) {
    return "it is priced differently";
  }
  if (description.slippageBps !== expected.slippageBps) {
    return "it allows a different shortfall";
  }
  if (description.refundsRent && expected.wrappedSolAccountExists) {
    return "it takes back rent this account already paid";
  }
  const { payment } = description;
  if (payment && !expected.payment) {
    return "it pays someone it should not";
  }
  if (!payment && expected.payment) {
    return "it does not make the payment";
  }
  if (payment && expected.payment) {
    if (payment.to.toBase58() !== expected.payment.to) {
      return "it pays someone other than the payout partner";
    }
    if (payment.mint.toBase58() !== expected.payment.mint) {
      return "it pays out a different currency";
    }
    if (payment.amount !== BigInt(expected.payment.amountRaw)) {
      return "it pays out a different amount";
    }
  }
  return null;
}

export interface ExpectedTransfer {
  /** The ordinary key the money leaves. */
  source: string;
  /** Who is paid. A token transfer may name only their associated account. */
  destination: string;
  mint: string;
  amountRaw: string;
}

/**
 * Returns the reason a prepared plain transfer, signed by an ordinary key
 * outside the Account, does not match, or null when it does.
 */
export function checkTransfer(
  base64: string,
  expected: ExpectedTransfer
): string | null {
  let description: TransactionDescription;
  try {
    description = describe(base64, expected.destination);
  } catch (err) {
    return `it could not be read (${(err as Error).message})`;
  }
  if (description.kind !== "transfer") {
    return description.kind === "unknown"
      ? `it is not a transfer (${description.reason})`
      : `it is not a transfer (${description.kind})`;
  }
  if (description.source.toBase58() !== expected.source) {
    return "it moves money out of another wallet";
  }
  const mint = description.mint === "SOL" ? "SOL" : description.mint.toBase58();
  if (mint !== expected.mint) {
    return "it sends a different currency";
  }
  if (description.amount !== BigInt(expected.amountRaw)) {
    return "it sends a different amount";
  }
  if (description.destination) {
    return description.destination.toBase58() === expected.destination
      ? null
      : "it pays someone else";
  }
  if (description.mint === "SOL" || !description.destinationTokenAccount) {
    return "it pays someone else";
  }
  const owner = new PublicKey(expected.destination);
  const paysOwner = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].some((program) =>
    associatedTokenAddress(
      owner,
      description.mint as PublicKey,
      program
    ).equals(description.destinationTokenAccount!)
  );
  return paysOwner ? null : "it pays someone else";
}

/**
 * Returns the reason a prepared rejection does not match, or null when it
 * does. It must only vote no, and only on the change the Consumer was shown.
 */
export function checkRejection(
  base64: string,
  expected: { vault: string; transactionIndex: string }
): string | null {
  if (!expected.transactionIndex) {
    return "it rejects a change that was not shown";
  }
  let description: TransactionDescription;
  try {
    description = describe(base64, expected.vault);
  } catch (err) {
    return `it could not be read (${(err as Error).message})`;
  }
  if (description.kind !== "vote") {
    return description.kind === "unknown"
      ? `it is not a rejection (${description.reason})`
      : `it is not a rejection (${description.kind})`;
  }
  if (description.vault.toBase58() !== expected.vault) {
    return "it votes on another account";
  }
  // A change still open is rejected; one already approved and serving its
  // time lock can only be cancelled. Either stops it, and nothing else may
  // ride along.
  const kinds = new Set(description.votes.map((v: Vote) => v.kind));
  if (kinds.size !== 1 || !(kinds.has("reject") || kinds.has("cancel"))) {
    return "it does more than reject the change";
  }
  return votesFor(
    description.proposal.toBase58(),
    description.settings.toBase58(),
    expected
  );
}

/** The changes a vote stops, or null when it is any other transaction. */
export function stoppedProposals(
  base64: string,
  vault: string
): { settings: PublicKey; proposals: PublicKey[]; signer: PublicKey } | null {
  let description: TransactionDescription;
  try {
    description = describe(base64, vault);
  } catch {
    return null;
  }
  if (description.kind === "stop-changes") return description;
  const [only] = description.kind === "vote" ? description.votes : [];
  return description.kind === "vote" &&
    description.votes.length === 1 &&
    (only?.kind === "reject" || only?.kind === "cancel")
    ? {
        settings: description.settings,
        proposals: [description.proposal],
        signer: only.signer,
      }
    : null;
}

/**
 * Returns the reason a vote to stop waiting changes does not match, or null
 * when it does.
 *
 * Replacing a lost passkey first stops any change to a spending rule that was
 * waiting. `staged` is what each one holds, read off the chain by this phone:
 * a change to the keys is never one of them, so a vote naming one is refused
 * rather than spent on cancelling it.
 */
export function checkStopsWaiting(
  base64: string,
  expected: { vault: string; approval: string },
  staged: readonly (StagedSettingsChange | null)[]
): string | null {
  const stopped = stoppedProposals(base64, expected.vault);
  if (!stopped) return "it does more than stop the changes that are waiting";
  if (stopped.signer.toBase58() !== expected.approval) {
    return "it is signed by a key this phone does not hold";
  }
  for (const proposal of stopped.proposals) {
    const change = staged.find((read) => read?.proposal.equals(proposal));
    if (!change) return "a change it stops could not be read";
    if (
      change.actions.length === 0 ||
      !change.actions.every((action) => POLICY_ACTIONS.has(action.kind))
    ) {
      return "it stops a change to more than a spending rule";
    }
  }
  return null;
}

const POLICY_ACTIONS: ReadonlySet<string> = new Set([
  "policy-create",
  "policy-update",
  "policy-remove",
]);

/**
 * The two rule shapes an Account carries: the Spending Limit, drawn on by the
 * passkey alone, and the above-limit rule, which needs both phone keys. A
 * rule of any other shape, or naming any other key, would let something other
 * than this phone move money.
 */
function termsAllowed(
  terms: PolicyTerms,
  signers: AccountSigners
): string | null {
  const named = terms.signers.map((s) => s.toBase58());
  switch (terms.kind) {
    case "spending-limit":
      return named.length === 1 &&
        named[0] === signers.primary &&
        terms.threshold === 1
        ? null
        : "it lets a key other than your passkey spend under the limit";
    case "program-interaction": {
      const both =
        named.length === 2 &&
        named.includes(signers.primary) &&
        named.includes(signers.approval);
      return both && terms.threshold === 2
        ? null
        : "it lets a payment above the limit go through without both keys";
    }
    default:
      return "it sets up a kind of spending rule this app does not use";
  }
}

function votesFor(
  proposal: string,
  settings: string,
  expected: { transactionIndex?: string }
): string | null {
  if (expected.transactionIndex === undefined) return null;
  const pinned = deriveProposalAddress(
    new PublicKey(settings),
    BigInt(expected.transactionIndex)
  ).toBase58();
  return proposal === pinned ? null : "it approves a different change";
}

export interface ExpectedPolicyUpgrade {
  vault: string;
  /** The Account's two spending keys, which the rule must go on naming. */
  primary: string;
  approval: string;
}

/**
 * Returns the reason a step of turning Swap on does not match, or null when it
 * does.
 *
 * The change rewrites the rule that governs every Spend above the limit, so
 * it is held to the one rewrite Swap needs and nothing looser: the same two
 * keys, both still required, no delay added, and exactly the programs this
 * build of the app knows. A rule naming a third key or one more program would
 * be a way into the Account that only shows a day later.
 */
export function checkSwapAccess(
  base64: string,
  expected: ExpectedPolicyUpgrade,
  staged: StagedSettingsChange | null = null
): string | null {
  return policyUpgradeMismatch(base64, expected, staged, (actions, settings) =>
    swapRewriteMismatch(
      actions,
      [expected.primary, expected.approval],
      settings
    )
  );
}

/**
 * Returns the reason a step of turning on paying with other assets does not
 * match, or null when it does.
 *
 * The change may add the one checkout rule this build agrees to and nothing
 * else. Where the rule is kept is not checked: the program only accepts the
 * next free place, and a rule with these exact terms is safe in any of them.
 */
export function checkOtherAssets(
  base64: string,
  expected: ExpectedPolicyUpgrade & { rule: ExpectedCheckoutSwap },
  staged: StagedSettingsChange | null = null
): string | null {
  return policyUpgradeMismatch(base64, expected, staged, (actions) => {
    const [action, ...others] = actions;
    if (!action || others.length > 0 || action.kind !== "policy-create") {
      return "it changes more than paying with other assets needs";
    }
    return checkoutRuleMismatch(action.terms, expected.rule, {
      vault: expected.vault,
      signers: { primary: expected.primary },
    });
  });
}

/**
 * Holds any step of a one-policy change to `ruleMismatch`, whether the step
 * carries the change itself or only votes on it.
 */
function policyUpgradeMismatch(
  base64: string,
  expected: ExpectedPolicyUpgrade,
  staged: StagedSettingsChange | null,
  ruleMismatch: (
    actions: readonly SettingsChangeAction[],
    settings: PublicKey
  ) => string | null
): string | null {
  let description: TransactionDescription;
  try {
    description = describe(base64, expected.vault);
  } catch (err) {
    return `it could not be read (${(err as Error).message})`;
  }

  const keys = [expected.primary, expected.approval];
  // The steps after staging carry an approval or the execute and no actions,
  // so what they act on is not in the message. It is held to the same rule as
  // read from the chain: any other change waiting on this Account could
  // otherwise be passed off as the next step of this one.
  if (description.kind === "vote") {
    if (description.vault.toBase58() !== expected.vault) {
      return "it approves a change on another account";
    }
    if (
      !description.votes.every(
        (vote) =>
          vote.kind !== "reject" && keys.includes(vote.signer.toBase58())
      )
    ) {
      return "it carries a vote that is not this account's";
    }
    if (!staged || !staged.proposal.equals(description.proposal)) {
      return "the change it approves could not be read";
    }
    return ruleMismatch(staged.actions, description.settings);
  }
  if (description.kind !== "settings") {
    return description.kind === "unknown"
      ? `it is not a settings change (${description.reason})`
      : `it is not a settings change (${description.kind})`;
  }
  if (description.vault.toBase58() !== expected.vault) {
    return "it changes another account";
  }
  if (
    !description.votes.every(
      (vote) => vote.kind === "approve" && keys.includes(vote.signer.toBase58())
    )
  ) {
    return "it carries a vote that is not this account's";
  }
  return ruleMismatch(description.actions, description.settings);
}

/**
 * The proposal a transaction votes on or executes without saying what it
 * does, or null when the transaction carries its own actions.
 */
export function proposalVotedOn(
  base64: string,
  vault: string
): { settings: PublicKey; proposal: PublicKey } | null {
  try {
    const description = describe(base64, vault);
    return description.kind === "vote"
      ? { settings: description.settings, proposal: description.proposal }
      : null;
  } catch {
    return null;
  }
}

/**
 * Where every Account keeps the rule for Spends above its limit. Fixed when
 * the Account is created, so it is derived here and not taken from anyone.
 */
const ABOVE_LIMIT_POLICY_SEED = 2n;

/** Why `actions` are not the one rewrite Swap needs, or null when they are. */
function swapRewriteMismatch(
  actions: readonly SettingsChangeAction[],
  keys: readonly string[],
  settings: PublicKey
): string | null {
  const [action, ...others] = actions;
  if (!action || others.length > 0 || action.kind !== "policy-update") {
    return "it changes more than the spending rule Swap needs";
  }
  // An update replaces the whole policy it names. The same terms written
  // over the Spending Limit would pass every check below and leave the
  // Account unable to make an ordinary payment.
  const aboveLimit = derivePolicyAddress(settings, ABOVE_LIMIT_POLICY_SEED);
  if (!action.policy.equals(aboveLimit)) {
    return "it rewrites a different spending rule";
  }
  const { terms } = action;
  if (terms.kind !== "program-interaction" || !terms.programOnly) {
    return "it rewrites a different kind of spending rule";
  }
  // The rule this replaces never lapses. One that did would switch off
  // every payment above the limit when its time came, not only Swap.
  if (terms.expires) {
    return "it makes the spending rule expire";
  }
  const signers = terms.signers.map((signer) => signer.toBase58());
  if (
    signers.length !== 2 ||
    !keys.every((key) => signers.includes(key)) ||
    terms.threshold !== 2 ||
    terms.timeLock !== 0
  ) {
    return "it changes who can approve a payment";
  }
  const programs = terms.allowedPrograms.map((program) => program.toBase58());
  const known = ABOVE_LIMIT_PROGRAM_ALLOWLIST.map((program) =>
    program.toBase58()
  );
  if (
    programs.length !== known.length ||
    !programs.every((program, i) => program === known[i])
  ) {
    return "it allows programs this app does not know";
  }
  return null;
}

function actionAllowed(
  action: SettingsChangeAction,
  expected: ExpectedSettings,
  budget: Budget,
  settings: PublicKey
): string | null {
  switch (action.kind) {
    case "add-signer": {
      if (
        expected.addSignerPermissions === undefined ||
        action.permissions !== expected.addSignerPermissions
      ) {
        return "it gives a new key more power than this change allows";
      }
      if (expected.addSigners) {
        return expected.addSigners.includes(action.key.toBase58())
          ? null
          : "it adds a key that was not part of this change";
      }
      if (budget.addSigners <= 0) {
        return "it adds a key that was not part of this change";
      }
      budget.addSigners -= 1;
      return null;
    }
    case "remove-signer": {
      if (expected.removeSigners) {
        return expected.removeSigners.includes(action.key.toBase58())
          ? null
          : "it removes a key that was not part of this change";
      }
      if (budget.removeSigners <= 0) {
        return "it removes a key that was not part of this change";
      }
      const removed = action.key.toBase58();
      if (
        removed === expected.signers.primary ||
        removed === expected.signers.approval
      ) {
        return "it removes a key this phone holds";
      }
      budget.removeSigners -= 1;
      return null;
    }
    case "set-time-lock":
      return action.seconds === expected.setTimeLockSeconds
        ? null
        : "it changes how long a change waits";
    case "change-threshold":
      return action.threshold === expected.changeThreshold
        ? null
        : "it changes how many approvals are needed";
    case "policy-create": {
      if (
        action.terms.kind === "program-interaction" &&
        action.terms.checkoutSwap
      ) {
        return checkoutSwapAllowed(action, expected, budget);
      }
      if (budget.policyCreates <= 0) {
        return "it sets up a spending rule that was not part of this change";
      }
      const terms = termsAllowed(action.terms, expected.signers);
      if (terms) return terms;
      budget.policyCreates -= 1;
      return null;
    }
    case "policy-update": {
      if (
        action.terms.kind === "program-interaction" &&
        action.terms.checkoutSwap
      ) {
        return checkoutSwapMoveAllowed(action, expected, budget, settings);
      }
      // Moving a signer rewrites the rules that name it, because an update
      // replaces the whole policy. What must not survive is the key the change
      // is retiring: a rule that still names it would leave the old phone able
      // to approve.
      if (budget.policyUpdates <= 0) {
        return "it rewrites a spending rule that was not part of this change";
      }
      const signers = action.terms.signers.map((s) => s.toBase58());
      const retained = (expected.removeSigners ?? []).find((key) =>
        signers.includes(key)
      );
      if (retained) {
        return "it leaves the retired key on a spending rule";
      }
      const terms = termsAllowed(action.terms, expected.signers);
      if (terms) return terms;
      budget.policyUpdates -= 1;
      return null;
    }
    case "policy-remove":
      if (budget.policyRemovals <= 0) {
        return "it takes away a spending rule that was not part of this change";
      }
      budget.policyRemovals -= 1;
      return null;
    default:
      return "it carries a change that was not part of this request";
  }
}

function checkoutSwapAllowed(
  action: Extract<SettingsChangeAction, { kind: "policy-create" }>,
  expected: ExpectedSettings,
  budget: Budget
): string | null {
  const rule = expected.checkoutSwap;
  if (!rule || budget.checkoutSwapCreates <= 0) {
    return "it sets up a checkout rule that was not part of this change";
  }
  if (action.seed !== CHECKOUT_SWAP_POLICY_SEED) {
    return "it puts the checkout rule in a different place";
  }
  const mismatch = checkoutRuleMismatch(action.terms, rule, expected);
  if (mismatch) return mismatch;
  budget.checkoutSwapCreates -= 1;
  return null;
}

function checkoutSwapMoveAllowed(
  action: Extract<SettingsChangeAction, { kind: "policy-update" }>,
  expected: ExpectedSettings,
  budget: Budget,
  settings: PublicKey
): string | null {
  const rule = expected.checkoutSwapMove;
  if (!rule || budget.checkoutSwapMoves <= 0) {
    return "it rewrites a checkout rule that was not part of this change";
  }
  const held = expected.heldCheckoutRule;
  if (!held?.policy.equals(action.policy) || !held.settings.equals(settings)) {
    return "it rewrites a rule that is not the checkout rule";
  }
  const mismatch = checkoutRuleMismatch(action.terms, rule, expected);
  if (mismatch) return mismatch;
  budget.checkoutSwapMoves -= 1;
  return null;
}

/** Whether the rule is exactly the checkout-swap rule this build agrees to. */
function checkoutRuleMismatch(
  terms: PolicyTerms,
  rule: ExpectedCheckoutSwap,
  expected: { vault: string; signers: { primary: string } }
): string | null {
  if (terms.kind !== "program-interaction" || !terms.checkoutSwap) {
    return "it sets up a different kind of checkout rule";
  }
  const named = terms.signers.map((s) => s.toBase58());
  if (
    named.length !== 2 ||
    !named.includes(expected.signers.primary) ||
    !named.includes(rule.guard) ||
    terms.threshold !== 2
  ) {
    return "it lets a key other than Prydd's checkout key pay with your passkey";
  }
  if (terms.timeLock !== 0 || terms.expires) {
    return "it changes how the checkout rule works";
  }
  const usdc = new PublicKey(rule.usdcMint);
  const pinned = terms.checkoutSwap;
  if (!pinned.settlementMint.equals(usdc)) {
    return "it lets a checkout pay out in a different currency";
  }
  if (
    !pinned.settlementAccount.equals(
      associatedTokenAddress(
        new PublicKey(rule.settlementOwner),
        usdc,
        TOKEN_PROGRAM_ID
      )
    )
  ) {
    return "it lets a checkout pay someone other than Prydd";
  }
  if (
    !pinned.vaultSettlementAccount.equals(
      associatedTokenAddress(
        new PublicKey(expected.vault),
        usdc,
        TOKEN_PROGRAM_ID
      )
    )
  ) {
    return "it lets a checkout swap into another account";
  }
  return null;
}

/**
 * Returns the reason a prepared settings change does not match, or null when
 * it does. Every action in the message must be one the caller named.
 */
export function checkSettings(
  base64: string,
  expected: ExpectedSettings
): string | null {
  let description: TransactionDescription;
  try {
    description = describe(base64, expected.vault);
  } catch (err) {
    return `it could not be read (${(err as Error).message})`;
  }
  return settingsMismatch(description, expected);
}

function settingsMismatch(
  description: TransactionDescription,
  expected: ExpectedSettings
): string | null {
  if (description.kind === "paired-execute") {
    return pairedExecuteMismatch(description, expected);
  }
  // A later step of a change staged earlier carries votes and no actions.
  if (description.kind === "vote") {
    if (description.vault.toBase58() !== expected.vault) {
      return "it approves a change on another account";
    }
    return votesFor(
      description.proposal.toBase58(),
      description.settings.toBase58(),
      expected
    );
  }
  if (description.kind !== "settings") {
    return description.kind === "unknown"
      ? `it is not a settings change (${description.reason})`
      : `it is not a settings change (${description.kind})`;
  }
  if (description.vault.toBase58() !== expected.vault) {
    return "it changes another account";
  }
  if (
    expected.transactionIndex !== undefined &&
    description.transactionIndex !== BigInt(expected.transactionIndex)
  ) {
    return "it is a different change";
  }

  const budget: Budget = {
    policyCreates: expected.policyCreates ?? 0,
    policyUpdates: expected.policyUpdates ?? 0,
    policyRemovals: expected.policyRemovals ?? 0,
    addSigners: expected.maxAddSigners ?? 0,
    removeSigners: expected.maxRemoveSigners ?? 0,
    checkoutSwapCreates: expected.checkoutSwap ? 1 : 0,
    checkoutSwapMoves: expected.checkoutSwapMove ? 1 : 0,
  };
  for (const action of description.actions) {
    const reason = actionAllowed(
      action,
      expected,
      budget,
      description.settings
    );
    if (reason) return reason;
  }

  if (expected.addSigners) {
    const added = description.actions.filter((a) => a.kind === "add-signer");
    if (added.length !== expected.addSigners.length) {
      return "it does not add the key this change is for";
    }
  }
  if (expected.removeSigners) {
    const removed = description.actions.filter(
      (a) => a.kind === "remove-signer"
    );
    if (removed.length !== expected.removeSigners.length) {
      return "it does not remove the key this change is for";
    }
  }
  if (
    expected.setTimeLockSeconds !== undefined &&
    !description.actions.some((a) => a.kind === "set-time-lock")
  ) {
    return "it does not set the waiting period this change is for";
  }
  if (budget.policyCreates !== 0) {
    return "it does not set up the spending rules this change is for";
  }
  if (budget.policyRemovals !== 0) {
    return "it does not take away the spending rule this change is for";
  }
  return null;
}

/**
 * An execute of the checkout-swap move and the change it travels with, in that
 * order. The move carries no actions in this message, so it is held to the
 * rewrite read off the chain: otherwise any approved change waiting on the
 * Account could ride along as "the move".
 */
function pairedExecuteMismatch(
  description: Extract<TransactionDescription, { kind: "paired-execute" }>,
  expected: ExpectedSettings
): string | null {
  const paired = expected.pairedMove;
  if (!paired || expected.transactionIndex === undefined) {
    return "it lands a change that was not part of this request";
  }
  if (description.vault.toBase58() !== expected.vault) {
    return "it lands a change on another account";
  }
  if (description.signer.toBase58() !== expected.signers.approval) {
    return "it is signed by a key this phone does not hold";
  }
  const [move, change] = description.proposals;
  const pin = (index: string) =>
    deriveProposalAddress(description.settings, BigInt(index));
  if (
    !move.equals(pin(paired.transactionIndex)) ||
    !change.equals(pin(expected.transactionIndex))
  ) {
    return "it lands a different change";
  }
  const staged = paired.staged;
  if (!staged || !staged.proposal.equals(move)) {
    return "the change it lands beside this one could not be read";
  }
  const [action] = staged.actions;
  if (staged.actions.length !== 1 || action?.kind !== "policy-update") {
    return "it lands a change that was not part of this request";
  }
  const budget: Budget = {
    policyCreates: 0,
    policyUpdates: 0,
    policyRemovals: 0,
    addSigners: 0,
    removeSigners: 0,
    checkoutSwapCreates: 0,
    checkoutSwapMoves: 1,
  };
  return actionAllowed(action, expected, budget, description.settings);
}

/** The one rule a settings change rewrites, or null when it is anything else. */
export function rewrittenPolicy(base64: string, vault: string) {
  try {
    const description = describe(base64, vault);
    return description.kind === "settings"
      ? onlyRewrite(description.actions)
      : null;
  } catch {
    return null;
  }
}

export function onlyRewrite(
  actions: readonly SettingsChangeAction[]
): PublicKey | null {
  const [action] = actions;
  return actions.length === 1 && action?.kind === "policy-update"
    ? action.policy
    : null;
}

/**
 * The proposals a transaction executes when it lands two changes at once,
 * the first being the one its message does not describe.
 */
export function pairedProposals(
  base64: string,
  vault: string
): { settings: PublicKey; proposals: [PublicKey, PublicKey] } | null {
  try {
    const description = describe(base64, vault);
    return description.kind === "paired-execute"
      ? { settings: description.settings, proposals: description.proposals }
      : null;
  } catch {
    return null;
  }
}

export interface ExpectedProvisioning {
  vault: string;
  signers: AccountSigners;
  setTimeLockSeconds: number;
  /** Null when this build was not configured for it: no such rule is accepted. */
  checkoutSwap: ExpectedCheckoutSwap | null;
  /**
   * The change's index as the backend reports it. Reading a `write` step
   * needs it, and a wrong one makes the read fail rather than pass.
   */
  transactionIndex?: string;
}

/**
 * Returns the reason a step of setting an Account up does not match, or null
 * when it does.
 *
 * With the checkout-swap rule the change no longer fits beside its approvals,
 * so it arrives in two pieces: the change written alone, then the proposal,
 * both approvals and the execute. Neither piece reads as a settings change on
 * its own, so each is read here by restoring or setting aside the proposal,
 * and then held to exactly what the one-piece form is held to.
 */
export function checkProvisioning(
  base64: string,
  expected: ExpectedProvisioning
): string | null {
  const settings: ExpectedSettings = {
    vault: expected.vault,
    signers: expected.signers,
    policyCreates: 2,
    setTimeLockSeconds: expected.setTimeLockSeconds,
    transactionIndex: expected.transactionIndex,
    checkoutSwap: expected.checkoutSwap ?? undefined,
  };
  const description = describe(base64, expected.vault);
  if (description.kind !== "unknown") {
    return settingsMismatch(description, settings);
  }

  let message: TransactionMessage;
  try {
    const tx = readTransaction(Buffer.from(base64, "base64"));
    if (tx.message.addressTableLookups.length > 0) {
      return `it is not a settings change (${description.reason})`;
    }
    message = TransactionMessage.decompile(tx.message);
  } catch (err) {
    return `it could not be read (${(err as Error).message})`;
  }

  const proposals = message.instructions.filter(isCreateProposal);
  if (proposals.length === 0) {
    return writtenChangeMismatch(message, settings, description.reason);
  }
  if (proposals.length > 1) {
    return "it proposes more than one change";
  }
  return proposedChangeMismatch(message, proposals[0]!, settings);
}

/** The change alone, read beside the proposal it is about to get. */
function writtenChangeMismatch(
  message: TransactionMessage,
  expected: ExpectedSettings,
  reason: string
): string | null {
  const change = message.instructions.find((ix) =>
    ix.programId.equals(PROGRAM_ID)
  );
  if (!change || expected.transactionIndex === undefined) {
    return `it is not a settings change (${reason})`;
  }
  const [settings] = change.keys;
  if (!settings) return "it could not be read";
  const restored = withInstructions(message, [
    ...message.instructions,
    createProposal(
      settings.pubkey,
      expected.vault,
      BigInt(expected.transactionIndex),
      new PublicKey(expected.signers.primary),
      message.payerKey
    ),
  ]);
  const description = describe(restored, expected.vault);
  if (description.kind !== "settings") {
    return description.kind === "unknown"
      ? `it is not a settings change (${description.reason})`
      : `it is not a settings change (${description.kind})`;
  }
  if (description.votes.length > 0) {
    return "it approves a change before proposing it";
  }
  return settingsMismatch(description, expected);
}

/**
 * The proposal for a change written earlier, with its approvals and execute.
 *
 * What the change does is not in this message, so it cannot be held to the
 * actions here. It was written by a step only this phone's keys could sign,
 * which this check read in full before signing.
 */
function proposedChangeMismatch(
  message: TransactionMessage,
  proposal: TransactionInstruction,
  expected: ExpectedSettings
): string | null {
  const rest = withInstructions(
    message,
    message.instructions.filter((ix) => ix !== proposal)
  );
  const description = describe(rest, expected.vault);
  if (description.kind !== "vote") {
    return description.kind === "unknown"
      ? `it is not a settings change (${description.reason})`
      : `it is not a settings change (${description.kind})`;
  }
  const mismatch = settingsMismatch(description, expected);
  if (mismatch) return mismatch;

  const keys = [expected.signers.primary, expected.signers.approval];
  if (
    !description.votes.every(
      (vote) => vote.kind !== "reject" && keys.includes(vote.signer.toBase58())
    )
  ) {
    return "it carries a vote that is not this account's";
  }

  const index = u64At(proposal.data, 8);
  const [, , creator, rentPayer] = proposal.keys;
  if (index === null || !creator || !rentPayer) return "it could not be read";
  const rebuilt = createProposal(
    description.settings,
    expected.vault,
    index,
    creator.pubkey,
    rentPayer.pubkey
  );
  const same =
    sameBytes(rebuilt.data, proposal.data) &&
    rebuilt.keys.length === proposal.keys.length &&
    rebuilt.keys.every((key, i) => key.pubkey.equals(proposal.keys[i]!.pubkey));
  if (!same || !description.proposal.equals(proposal.keys[1]!.pubkey)) {
    return "it proposes a different change than it approves";
  }
  if (!creator.pubkey.equals(new PublicKey(expected.signers.primary))) {
    return "it is proposed by a key that is not this phone's";
  }
  return null;
}

/**
 * A bare proposal for the change at `transactionIndex`. Taken from the one
 * public builder whose second instruction is exactly that.
 */
function createProposal(
  settings: PublicKey,
  vault: string,
  transactionIndex: bigint,
  creator: PublicKey,
  rentPayer: PublicKey
): TransactionInstruction {
  return buildSetTimeLock({
    addresses: { settings, vault: new PublicKey(vault) },
    seconds: 0,
    proposer: creator,
    rentPayer,
    transactionIndex,
  })[1]!;
}

let createProposalDiscriminator: Uint8Array | null = null;

function isCreateProposal(ix: TransactionInstruction): boolean {
  createProposalDiscriminator ??= Uint8Array.from(
    createProposal(
      PublicKey.default,
      PublicKey.default.toBase58(),
      0n,
      PublicKey.default,
      PublicKey.default
    ).data
  ).slice(0, 8);
  return (
    ix.programId.equals(PROGRAM_ID) &&
    sameBytes(Uint8Array.from(ix.data).slice(0, 8), createProposalDiscriminator)
  );
}

// Plain byte reads: on Hermes a slice of a Buffer is a bare Uint8Array, so
// Buffer methods on one throw on the phone while passing under Node.
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function u64At(data: Uint8Array, offset: number): bigint | null {
  if (data.length < offset + 8) return null;
  let value = 0n;
  for (let i = 7; i >= 0; i--) {
    value = (value << 8n) | BigInt(data[offset + i]!);
  }
  return value;
}

// Synthetic reconstruction for verification only. Combining two on-chain
// steps can exceed one packet. Never sign or send this representation.
function withInstructions(
  message: TransactionMessage,
  instructions: TransactionInstruction[]
): string {
  const compiled = new TransactionMessage({
    payerKey: message.payerKey,
    recentBlockhash: message.recentBlockhash,
    instructions,
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(compiled).serialize()).toString(
    "base64"
  );
}

export function assertProvisioning(
  base64: string,
  expected: ExpectedProvisioning
): void {
  const reason = checkProvisioning(base64, expected);
  if (reason) throw new TransactionMismatchError(reason);
}

export function assertSpend(base64: string, expected: ExpectedSpend): void {
  const reason = checkSpend(base64, expected);
  if (reason) throw new TransactionMismatchError(reason);
}

export function assertPayment(base64: string, expected: ExpectedPayment): void {
  const reason = checkPayment(base64, expected);
  if (reason) throw new TransactionMismatchError(reason);
}

export function assertTransfer(
  base64: string,
  expected: ExpectedTransfer
): void {
  const reason = checkTransfer(base64, expected);
  if (reason) throw new TransactionMismatchError(reason);
}

export function assertRejection(
  base64: string,
  expected: { vault: string; transactionIndex: string }
): void {
  const reason = checkRejection(base64, expected);
  if (reason) throw new TransactionMismatchError(reason);
}

export function assertStopsWaiting(
  base64: string,
  expected: Parameters<typeof checkStopsWaiting>[1],
  staged: Parameters<typeof checkStopsWaiting>[2]
): void {
  const reason = checkStopsWaiting(base64, expected, staged);
  if (reason) throw new TransactionMismatchError(reason);
}

export function assertSettings(
  base64: string,
  expected: ExpectedSettings
): void {
  const reason = checkSettings(base64, expected);
  if (reason) throw new TransactionMismatchError(reason);
}

/** What a Consumer is told when a prepared request does not match. */
export const MISMATCH_MESSAGE =
  "This request did not match what you approved, so nothing was sent. Try again, and tell us if it keeps happening.";
