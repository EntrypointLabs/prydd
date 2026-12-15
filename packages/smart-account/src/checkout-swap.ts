import { Buffer } from "buffer";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { instructions, types, utils } from "@sqds/smart-account";
import type { generated } from "@sqds/smart-account";

import { JUPITER_PROGRAM_ID, TOKEN_PROGRAM_ID } from "./programs.js";
import { associatedTokenAddress } from "./spend.js";
import { JUPITER_ROUTE_ACCOUNTS, assertVaultRoute } from "./swap.js";
import type { AccountAddresses } from "./types.js";

const { Permissions } = types;
const PRIMARY_ACCOUNT_INDEX = 0;
const TOKEN_TRANSFER_CHECKED = 12;

/** Anchor's discriminator for Jupiter's `shared_accounts_route`. */
export const JUPITER_SHARED_ROUTE_DISCRIMINATOR = Uint8Array.from([
  193, 32, 155, 51, 65, 214, 156, 129,
]);

/** Index of each constraint in the checkout-swap policy, in creation order. */
export const CHECKOUT_SWAP_CONSTRAINTS = {
  jupiterRoute: 0,
  settlementTransfer: 1,
} as const;

export interface CheckoutSwapTerms {
  /** The only asset a route may pay out, and the only asset that may leave. */
  settlementMint: PublicKey;
  /** Prydd's settlement token account: the only place money may leave to. */
  settlementAccount: PublicKey;
  /**
   * The vault's own settlement-asset account. The route must pay into it, so
   * a swap cannot hand its output straight to someone else.
   */
  vaultSettlementAccount: PublicKey;
}

/**
 * The policy behind paying a merchant from any held token, signed in the
 * Checkout popup without the phone.
 *
 * Signers under it may only do two things: swap through Jupiter
 * into the settlement asset, and move the settlement asset to Prydd's
 * settlement account. What goes into the swap is deliberately open, which is
 * what lets a token launched tomorrow pay without a policy change. What can
 * leave the Account is not: one asset, one destination, which Prydd forwards
 * to the merchant against a Payment or refunds.
 *
 * No spending limits are attached. A ProgramInteraction policy with even one
 * limit demands an entry for every mint whose balance falls, and the point
 * here is that the input mint is unknown in advance.
 */
export function checkoutSwapPolicyAction({
  policySeed,
  primary,
  guard,
  terms,
}: {
  policySeed: bigint;
  primary: PublicKey;
  /**
   * A Prydd-held key that co-signs only swaps it priced itself. Required:
   * with the passkey alone, a stolen passkey could sell the Account's tokens
   * into a pool its thief controls, because a route's price terms are chosen
   * by whoever builds it.
   */
  guard: PublicKey;
  terms: CheckoutSwapTerms;
}): generated.SettingsAction {
  if (guard.equals(primary)) {
    throw new Error("the guard must be a different key from the passkey");
  }
  return {
    __kind: "PolicyCreate",
    seed: policySeed,
    policyCreationPayload: {
      __kind: "ProgramInteraction",
      fields: [
        {
          accountIndex: PRIMARY_ACCOUNT_INDEX,
          instructionsConstraints: [
            {
              programId: JUPITER_PROGRAM_ID,
              accountConstraints: [
                // The vault's own USDC account. The Token program refuses to
                // credit it with any other mint, so this also fixes the
                // output asset, and it keeps the output inside the Account.
                pinned(JUPITER_ROUTE_ACCOUNTS.destination, [
                  terms.vaultSettlementAccount,
                ]),
                // Jupiter's own address in this slot means "no platform fee",
                // so nobody can skim the swap through a fee account.
                pinned(JUPITER_ROUTE_ACCOUNTS.platformFee, [
                  JUPITER_PROGRAM_ID,
                ]),
              ],
              dataConstraints: [
                {
                  dataOffset: 0,
                  dataValue: {
                    __kind: "U8Slice",
                    // Pinned so a different Jupiter instruction, whose
                    // accounts sit at other positions, cannot slip past the
                    // account checks above.
                    fields: [JUPITER_SHARED_ROUTE_DISCRIMINATOR],
                  },
                  operator: 0,
                },
              ],
            },
            {
              programId: TOKEN_PROGRAM_ID,
              accountConstraints: [
                pinned(1, [terms.settlementMint]),
                pinned(2, [terms.settlementAccount]),
              ],
              dataConstraints: [
                {
                  dataOffset: 0,
                  dataValue: { __kind: "U8", fields: [TOKEN_TRANSFER_CHECKED] },
                  operator: 0,
                },
              ],
            },
          ],
          preHook: null,
          postHook: null,
          spendingLimits: [],
        },
      ],
    },
    signers: [primary, guard].map((key) => ({
      key,
      permissions: Permissions.all(),
    })),
    threshold: 2,
    timeLock: 0,
    startTimestamp: null,
    expirationArgs: null,
  };
}

/**
 * The checkout-swap policy restated for another passkey beside the same
 * guard. `PolicyUpdate` replaces the whole policy, so everything else is
 * taken from the create path rather than written out a second time.
 */
export function checkoutSwapPolicyUpdateAction({
  policy,
  primary,
  guard,
  terms,
}: {
  policy: PublicKey;
  primary: PublicKey;
  guard: PublicKey;
  terms: CheckoutSwapTerms;
}): generated.SettingsAction {
  const create = checkoutSwapPolicyAction({
    policySeed: 0n,
    primary,
    guard,
    terms,
  });
  if (create.__kind !== "PolicyCreate") {
    throw new Error("the checkout-swap policy is always a creation");
  }
  return {
    __kind: "PolicyUpdate",
    policy,
    policyUpdatePayload: create.policyCreationPayload,
    signers: create.signers,
    threshold: create.threshold,
    timeLock: create.timeLock,
    expirationArgs: create.expirationArgs,
  };
}

function pinned(
  accountIndex: number,
  keys: PublicKey[],
): generated.AccountConstraint {
  return {
    accountIndex,
    accountConstraint: { __kind: "Pubkey", fields: [keys] },
    owner: null,
  };
}

export interface BuildCheckoutSwapParams {
  addresses: AccountAddresses;
  policy: PublicKey;
  /** The passkey, then the guard. */
  signers: PublicKey[];
  /** Jupiter's `shared_accounts_route` into the settlement asset, built for the vault. */
  route: TransactionInstruction;
  settlementMint: PublicKey;
  settlementAccount: PublicKey;
  decimals: number;
  /** What the merchant is owed. At most the route's guaranteed output. */
  amount: bigint;
}

/**
 * Swap and pay in one policy call, signed by the passkey alone: the route
 * pays the vault, then the vault pays Prydd's settlement account.
 */
export function buildCheckoutSwap({
  addresses,
  policy,
  signers,
  route,
  settlementMint,
  settlementAccount,
  decimals,
  amount,
}: BuildCheckoutSwapParams): TransactionInstruction {
  assertVaultRoute(route, addresses.vault);
  const destinationMint =
    route.keys[JUPITER_ROUTE_ACCOUNTS.destinationMint]!.pubkey;
  if (!destinationMint.equals(settlementMint)) {
    throw new Error("the route does not pay the settlement asset");
  }
  const source = associatedTokenAddress(
    addresses.vault,
    settlementMint,
    TOKEN_PROGRAM_ID,
  );

  const transferData = Buffer.alloc(10);
  transferData.writeUInt8(TOKEN_TRANSFER_CHECKED, 0);
  transferData.writeBigUInt64LE(amount, 1);
  transferData.writeUInt8(decimals, 9);

  const inner = [
    vaultSigned(route, addresses.vault),
    new TransactionInstruction({
      programId: TOKEN_PROGRAM_ID,
      keys: [
        { pubkey: source, isSigner: false, isWritable: true },
        { pubkey: settlementMint, isSigner: false, isWritable: false },
        { pubkey: settlementAccount, isSigner: false, isWritable: true },
        { pubkey: addresses.vault, isSigner: true, isWritable: true },
      ],
      data: transferData,
    }),
  ];
  return underCheckoutSwapPolicy(
    inner,
    [
      CHECKOUT_SWAP_CONSTRAINTS.jupiterRoute,
      CHECKOUT_SWAP_CONSTRAINTS.settlementTransfer,
    ],
    { addresses, policy, signers },
  );
}

/**
 * Wraps vault instructions in a call against the checkout-swap policy, each
 * checked against the constraint at the matching index.
 */
export function underCheckoutSwapPolicy(
  inner: TransactionInstruction[],
  constraintIndices: number[],
  {
    addresses,
    policy,
    signers,
  }: { addresses: AccountAddresses; policy: PublicKey; signers: PublicKey[] },
): TransactionInstruction {
  const compiled = utils.instructionsToSynchronousTransactionDetails({
    vaultPda: addresses.vault,
    members: [],
    transaction_instructions: inner,
  });
  return instructions.executePolicyPayloadSync({
    policy,
    accountIndex: PRIMARY_ACCOUNT_INDEX,
    numSigners: signers.length,
    policyPayload: {
      __kind: "ProgramInteraction",
      fields: [
        {
          instructionConstraintIndices: Uint8Array.from(constraintIndices),
          transactionPayload: {
            __kind: "SyncTransaction",
            fields: [
              {
                accountIndex: PRIMARY_ACCOUNT_INDEX,
                instructions: compiled.instructions,
              },
            ],
          },
        },
      ],
    },
    instruction_accounts: [
      ...signers.map((pubkey) => ({
        pubkey,
        isSigner: true,
        isWritable: false,
      })),
      ...compiled.accounts,
    ],
  });
}

function vaultSigned(
  route: TransactionInstruction,
  vault: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: route.programId,
    data: route.data,
    keys: route.keys.map((key) =>
      key.pubkey.equals(vault)
        ? { pubkey: key.pubkey, isSigner: true, isWritable: true }
        : key,
    ),
  });
}

/** What a checkout-swap policy pins, read back off a policy payload. */
export interface CheckoutSwapPolicyTerms {
  vaultSettlementAccount: PublicKey;
  settlementMint: PublicKey;
  settlementAccount: PublicKey;
}

/**
 * Reads a program-interaction payload as a checkout-swap policy, or returns
 * null when it is anything else.
 *
 * Exact rather than lenient: the payload is rebuilt from the values it pins
 * and compared field for field, so a policy that loosens any constraint, adds
 * one, or attaches a hook is never mistaken for this one.
 */
export function readCheckoutSwapPolicy(
  payload: generated.ProgramInteractionPolicyCreationPayload,
): CheckoutSwapPolicyTerms | null {
  const [route, transfer] = payload.instructionsConstraints;
  if (payload.instructionsConstraints.length !== 2 || !route || !transfer) {
    return null;
  }
  const single = (c: generated.AccountConstraint | undefined) =>
    c?.accountConstraint.__kind === "Pubkey" &&
    c.accountConstraint.fields[0].length === 1
      ? c.accountConstraint.fields[0][0]!
      : null;
  const vaultSettlementAccount = single(route.accountConstraints[0]);
  const settlementMint = single(transfer.accountConstraints[0]);
  const settlementAccount = single(transfer.accountConstraints[1]);
  if (!vaultSettlementAccount || !settlementMint || !settlementAccount) {
    return null;
  }
  const terms = { vaultSettlementAccount, settlementMint, settlementAccount };

  const expected = checkoutSwapPolicyAction({
    policySeed: 0n,
    primary: PublicKey.default,
    guard: JUPITER_PROGRAM_ID,
    terms,
  });
  if (
    expected.__kind !== "PolicyCreate" ||
    expected.policyCreationPayload.__kind !== "ProgramInteraction"
  ) {
    return null;
  }
  return canonical(expected.policyCreationPayload.fields[0]) ===
    canonical(payload)
    ? terms
    : null;
}

function canonical(value: unknown): string {
  // Read the raw value: JSON.stringify applies toJSON before the replacer,
  // which turns a decoded BN into hex and a decoded Buffer into an object.
  return JSON.stringify(value, function (this: unknown, key: string) {
    const v = (this as Record<string, unknown>)[key];
    if (v instanceof PublicKey) return `pk:${v.toBase58()}`;
    if (typeof v === "bigint") return `n:${v.toString()}`;
    if (v instanceof Uint8Array) return `b:${Buffer.from(v).toString("hex")}`;
    if (
      v &&
      typeof v === "object" &&
      "toNumber" in v &&
      typeof (v as { toString: unknown }).toString === "function"
    ) {
      return `n:${(v as { toString(): string }).toString()}`;
    }
    if (typeof v === "number") return `n:${v}`;
    return v;
  });
}
