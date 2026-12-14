import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { instructions, utils } from "@sqds/smart-account";
import { describe, expect, it } from "vitest";

import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  associatedTokenAddress,
  buildCheckoutSwap,
  buildSwap,
  CHECKOUT_SWAP_CONSTRAINTS,
  deriveAccountAddresses,
  derivePolicyAddress,
  describeTransaction,
  JUPITER_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  WRAPPED_SOL_MINT,
  type TransactionDescription,
} from "../src/index.js";

const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const BONK = new PublicKey("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
const addresses = deriveAccountAddresses(11n);
const { vault } = addresses;
const policy = derivePolicyAddress(addresses.settings, 3n);
const feePayer = Keypair.generate().publicKey;
const primary = Keypair.generate().publicKey;
const guard = Keypair.generate().publicKey;
const settlementOwner = Keypair.generate().publicKey;
const key = () => Keypair.generate().publicKey;
const BLOCKHASH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
const context = { addresses };

const ata = (mint: PublicKey, owner = vault) =>
  associatedTokenAddress(owner, mint, TOKEN_PROGRAM_ID);
const settlementAccount = ata(USDC, settlementOwner);

/** A `shared_accounts_route` shaped the way Jupiter's API returns one. */
function route(
  sourceMint: PublicKey,
  amountIn: bigint,
  quotedOut: bigint,
  overrides: { destination?: PublicKey; destinationMint?: PublicKey } = {},
): TransactionInstruction {
  const destinationMint = overrides.destinationMint ?? USDC;
  const tail = Buffer.alloc(19);
  tail.writeBigUInt64LE(amountIn, 0);
  tail.writeBigUInt64LE(quotedOut, 8);
  tail.writeUInt16LE(50, 16);
  tail.writeUInt8(0, 18);
  const data = Buffer.concat([
    Buffer.from("c1209b3341d69c81", "hex"),
    Buffer.from([3, 1, 0, 0, 0, 7, 100, 0, 1]),
    tail,
  ]);
  const fixed: PublicKey[] = [
    TOKEN_PROGRAM_ID,
    key(),
    vault,
    ata(sourceMint),
    key(),
    key(),
    overrides.destination ?? ata(destinationMint),
    sourceMint,
    destinationMint,
    JUPITER_PROGRAM_ID,
    JUPITER_PROGRAM_ID,
    key(),
    JUPITER_PROGRAM_ID,
  ];
  return new TransactionInstruction({
    programId: JUPITER_PROGRAM_ID,
    data,
    keys: [...fixed, key(), key()].map((pubkey, i) => ({
      pubkey,
      isSigner: false,
      isWritable: i !== 0 && i !== 7 && i !== 8,
    })),
  });
}

function openAta(owner: PublicKey, mint: PublicKey, payer = feePayer) {
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata(mint, owner), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SYSTEM_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

function compile(ixs: TransactionInstruction[]): string {
  const message = new TransactionMessage({
    payerKey: feePayer,
    recentBlockhash: BLOCKHASH,
    instructions: ixs,
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(message).serialize()).toString(
    "base64",
  );
}

function checkoutSwap(
  overrides: Partial<Parameters<typeof buildCheckoutSwap>[0]> = {},
) {
  return buildCheckoutSwap({
    addresses,
    policy,
    signers: [primary, guard],
    route: route(BONK, 1_550_000_000_000n, 25_000_000n),
    settlementMint: USDC,
    settlementAccount,
    decimals: 6,
    amount: 24_500_000n,
    ...overrides,
  });
}

function transferChecked(
  source: PublicKey,
  destination: PublicKey,
  amount: bigint,
  authority = vault,
): TransactionInstruction {
  const data = Buffer.alloc(10);
  data.writeUInt8(12, 0);
  data.writeBigUInt64LE(amount, 1);
  data.writeUInt8(6, 9);
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: USDC, isSigner: false, isWritable: false },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: true },
    ],
    data,
  });
}

const signedByVault = (ix: TransactionInstruction) =>
  new TransactionInstruction({
    ...ix,
    keys: ix.keys.map((k) =>
      k.pubkey.equals(vault) ? { ...k, isSigner: true, isWritable: true } : k,
    ),
  });

/** Wraps arbitrary inner instructions as a checkout-swap call would be. */
function forge(
  inner: TransactionInstruction[],
  indices: number[] = inner.map((_, i) => i),
) {
  const compiled = utils.instructionsToSynchronousTransactionDetails({
    vaultPda: vault,
    members: [],
    transaction_instructions: inner,
  });
  return instructions.executePolicyPayloadSync({
    policy,
    accountIndex: 0,
    numSigners: 2,
    policyPayload: {
      __kind: "ProgramInteraction",
      fields: [
        {
          instructionConstraintIndices: Uint8Array.from(indices),
          transactionPayload: {
            __kind: "SyncTransaction",
            fields: [{ accountIndex: 0, instructions: compiled.instructions }],
          },
        },
      ],
    },
    instruction_accounts: [
      ...[primary, guard].map((pubkey) => ({
        pubkey,
        isSigner: true,
        isWritable: false,
      })),
      ...compiled.accounts,
    ],
  });
}

function reasonOf(described: TransactionDescription): string {
  expect(described.kind).toBe("unknown");
  return described.kind === "unknown" ? described.reason : "";
}

describe("describing a checkout-swap", () => {
  it("reads what goes in, what is paid, and to which account", () => {
    const described = describeTransaction(compile([checkoutSwap()]), context);
    expect(described).toMatchObject({
      kind: "checkout-swap",
      amountIn: 1_550_000_000_000n,
      quotedAmountOut: 25_000_000n,
      slippageBps: 50,
      minimumAmountOut: 24_875_000n,
      payment: { amount: 24_500_000n },
    });
    if (described.kind !== "checkout-swap") return;
    expect(described.vault.equals(vault)).toBe(true);
    expect(described.policy.equals(policy)).toBe(true);
    expect(described.signers.map((s) => s.toBase58())).toEqual([
      primary.toBase58(),
      guard.toBase58(),
    ]);
    expect(described.inputMint.equals(BONK)).toBe(true);
    expect(described.routeDestination.equals(ata(USDC))).toBe(true);
    expect(described.payment.mint.equals(USDC)).toBe(true);
    expect(described.payment.to.equals(settlementAccount)).toBe(true);
  });

  it("reads paying in SOL as its wrapped mint", () => {
    const described = describeTransaction(
      compile([
        checkoutSwap({
          route: route(WRAPPED_SOL_MINT, 200_000_000n, 25_000_000n),
        }),
      ]),
      context,
    );
    expect(described.kind).toBe("checkout-swap");
    if (described.kind !== "checkout-swap") return;
    expect(described.inputMint.equals(WRAPPED_SOL_MINT)).toBe(true);
  });

  it("reads past a priority fee and the vault's own accounts being opened", () => {
    const described = describeTransaction(
      compile([
        ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000 }),
        openAta(vault, USDC),
        openAta(vault, BONK),
        checkoutSwap(),
      ]),
      context,
    );
    expect(described.kind).toBe("checkout-swap");
  });

  it("reads past the account data limit that tells like Payments apart", () => {
    const tag = new TransactionInstruction({
      programId: ComputeBudgetProgram.programId,
      keys: [],
      data: Buffer.from([4, 0xf0, 0xde, 0xbc, 0x9a]),
    });
    expect(
      describeTransaction(compile([tag, checkoutSwap()]), context).kind,
    ).toBe("checkout-swap");
  });

  it("does not read as an ordinary swap that pays on", () => {
    const swap = buildSwap({
      addresses,
      policy: derivePolicyAddress(addresses.settings, 2n),
      signers: [primary, guard],
      route: route(BONK, 100n, 90n),
    });
    expect(describeTransaction(compile([swap]), context).kind).toBe("swap");
  });

  it("refuses a payment larger than the swap guarantees", () => {
    const reason = reasonOf(
      describeTransaction(
        compile([checkoutSwap({ amount: 24_875_001n })]),
        context,
      ),
    );
    expect(reason).toMatch(/more than the swap is sure to receive/);
  });

  it("refuses a route into someone else's account", () => {
    const stranger = key();
    const reason = reasonOf(
      describeTransaction(
        compile([
          forge([
            signedByVault(
              route(BONK, 100n, 90n, { destination: ata(USDC, stranger) }),
            ),
            transferChecked(ata(USDC, stranger), settlementAccount, 80n),
          ]),
        ]),
        context,
      ),
    );
    expect(reason).toMatch(/does not pay into the vault's token account/);
  });

  it("refuses a payment drawn on an account the route did not pay", () => {
    const reason = reasonOf(
      describeTransaction(
        compile([
          forge([
            signedByVault(route(BONK, 100n, 90n)),
            transferChecked(key(), settlementAccount, 80n),
          ]),
        ]),
        context,
      ),
    );
    expect(reason).toMatch(/does not draw on the account the route pays into/);
  });

  it("refuses a third instruction inside the call", () => {
    for (const indices of [
      [0, 1, 1],
      [0, 1],
    ]) {
      const described = describeTransaction(
        compile([
          forge(
            [
              signedByVault(route(BONK, 100n, 90n)),
              transferChecked(ata(USDC), settlementAccount, 80n),
              transferChecked(ata(USDC), settlementAccount, 1n),
            ],
            indices,
          ),
        ]),
        context,
      );
      expect(described.kind).toBe("unknown");
    }
  });

  it("refuses the payment coming first", () => {
    const reason = reasonOf(
      describeTransaction(
        compile([
          forge([
            transferChecked(ata(USDC), settlementAccount, 80n),
            signedByVault(route(BONK, 100n, 90n)),
          ]),
        ]),
        context,
      ),
    );
    expect(reason).toMatch(/not exactly a swap route followed by one payment/);
  });

  it("refuses a route that pays in something other than what is paid on", () => {
    const usdt = key();
    expect(() =>
      checkoutSwap({
        route: route(BONK, 100n, 90n, { destinationMint: usdt }),
      }),
    ).toThrow();
    const reason = reasonOf(
      describeTransaction(
        compile([
          forge([
            signedByVault(route(BONK, 100n, 90n, { destinationMint: usdt })),
            transferChecked(ata(usdt), settlementAccount, 80n),
          ]),
        ]),
        context,
      ),
    );
    expect(reason).toMatch(/asset other than the one it receives/);
  });

  it("refuses a checkout-swap out of another Account", () => {
    const other = deriveAccountAddresses(12n);
    const reason = reasonOf(
      describeTransaction(compile([checkoutSwap()]), { addresses: other }),
    );
    expect(reason).toMatch(/account other than this one/);
  });

  it("refuses a token account opened for a stranger", () => {
    const reason = reasonOf(
      describeTransaction(
        compile([openAta(key(), USDC), checkoutSwap()]),
        context,
      ),
    );
    expect(reason).toMatch(/does not use/);
  });

  it("refuses an account opened at the vault's cost", () => {
    const reason = reasonOf(
      describeTransaction(
        compile([openAta(vault, USDC, primary), checkoutSwap()]),
        context,
      ),
    );
    expect(reason).toMatch(/someone else's cost/);
  });

  it("refuses a plain transfer riding beside it", () => {
    const reason = reasonOf(
      describeTransaction(
        compile([checkoutSwap(), transferChecked(key(), key(), 1n, feePayer)]),
        context,
      ),
    );
    expect(reason).toMatch(/travelling with something else/);
  });

  it("refuses two checkout-swaps in one message", () => {
    const reason = reasonOf(
      describeTransaction(compile([checkoutSwap(), checkoutSwap()]), context),
    );
    expect(reason).toMatch(/travelling with something else/);
  });

  it("is read by its constraint indices, not by its shape alone", () => {
    expect(CHECKOUT_SWAP_CONSTRAINTS).toEqual({
      jupiterRoute: 0,
      settlementTransfer: 1,
    });
    const described = describeTransaction(
      compile([
        forge(
          [
            signedByVault(route(BONK, 100n, 90n)),
            transferChecked(ata(USDC), settlementAccount, 80n),
          ],
          [5, 1],
        ),
      ]),
      context,
    );
    expect(described.kind).not.toBe("checkout-swap");
  });
});
