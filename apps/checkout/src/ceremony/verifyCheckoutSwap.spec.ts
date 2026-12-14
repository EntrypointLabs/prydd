import { describe, expect, it } from 'vitest';
import {
  AddressLookupTableAccount,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import {
  associatedTokenAddress,
  buildCheckoutSwap,
  buildSpend,
  deriveAccountAddresses,
  derivePolicyAddress,
  JUPITER_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from '@prydd/smart-account';

import {
  assertCheckoutSwap,
  checkCheckoutSwap,
  loadLookupTables,
} from './verifyCheckoutSwap';

const USDC = new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
const BONK = new PublicKey('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263');
const addresses = deriveAccountAddresses(11n);
const { vault } = addresses;
const checkoutPolicy = derivePolicyAddress(addresses.settings, 3n);
const feePayer = Keypair.generate().publicKey;
const primary = Keypair.generate().publicKey;
const guard = Keypair.generate().publicKey;
const settlementOwner = Keypair.generate().publicKey;
const key = () => Keypair.generate().publicKey;
const ata = (owner: PublicKey, mint: PublicKey) =>
  associatedTokenAddress(owner, mint, TOKEN_PROGRAM_ID);

const expected = {
  signerAddress: primary.toBase58(),
  executionCluster: 'devnet',
  usdcSettlementRaw: '48000000',
  settlementOwner: settlementOwner.toBase58(),
  payWith: { mint: BONK.toBase58(), amountRaw: '2180000000000' },
};

/** A `shared_accounts_route` shaped the way Jupiter's API returns one. */
function route(
  sourceMint: PublicKey,
  amountIn: bigint,
  quotedOut: bigint,
): TransactionInstruction {
  const tail = Buffer.alloc(19);
  tail.writeBigUInt64LE(amountIn, 0);
  tail.writeBigUInt64LE(quotedOut, 8);
  tail.writeUInt16LE(50, 16);
  tail.writeUInt8(0, 18);
  const data = Buffer.concat([
    Buffer.from('c1209b3341d69c81', 'hex'),
    Buffer.from([3, 1, 0, 0, 0, 7, 100, 0, 1]),
    tail,
  ]);
  const keys = [
    TOKEN_PROGRAM_ID,
    key(),
    vault,
    ata(vault, sourceMint),
    key(),
    key(),
    ata(vault, USDC),
    sourceMint,
    USDC,
    JUPITER_PROGRAM_ID,
    JUPITER_PROGRAM_ID,
    key(),
    JUPITER_PROGRAM_ID,
    key(),
    key(),
  ];
  return new TransactionInstruction({
    programId: JUPITER_PROGRAM_ID,
    data,
    keys: keys.map((pubkey) => ({
      pubkey,
      isSigner: false,
      isWritable: true,
    })),
  });
}

function compile(
  instructions: TransactionInstruction[],
  lookupTables: AddressLookupTableAccount[] = [],
): string {
  const message = new TransactionMessage({
    payerKey: feePayer,
    recentBlockhash: 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k',
    instructions,
  }).compileToV0Message(lookupTables);
  return Buffer.from(new VersionedTransaction(message).serialize()).toString(
    'base64',
  );
}

function payment(
  options: {
    amount?: bigint;
    to?: PublicKey;
    sourceMint?: PublicKey;
    amountIn?: bigint;
    signers?: PublicKey[];
    lookupTables?: AddressLookupTableAccount[];
  } = {},
): string {
  return compile(
    [
      buildCheckoutSwap({
        addresses,
        policy: checkoutPolicy,
        signers: options.signers ?? [primary, guard],
        route: route(
          options.sourceMint ?? BONK,
          options.amountIn ?? 2_180_000_000_000n,
          49_000_000n,
        ),
        settlementMint: USDC,
        settlementAccount: options.to ?? ata(settlementOwner, USDC),
        decimals: 6,
        amount: options.amount ?? 48_000_000n,
      }),
    ],
    options.lookupTables,
  );
}

describe('checkCheckoutSwap', () => {
  it('accepts the payment the shopper chose', () => {
    expect(checkCheckoutSwap(payment(), expected)).toBeNull();
  });

  it('accepts taking less of the asset than shown', () => {
    expect(
      checkCheckoutSwap(payment({ amountIn: 2_000_000_000_000n }), expected),
    ).toBeNull();
  });

  it('refuses taking more of the asset than shown', () => {
    expect(
      checkCheckoutSwap(payment({ amountIn: 2_180_000_000_001n }), expected),
    ).toBe('it takes more than the amount shown');
  });

  it('refuses paying from an asset the shopper did not choose', () => {
    expect(checkCheckoutSwap(payment({ sourceMint: key() }), expected)).toBe(
      'it pays from a different asset than the one you chose',
    );
  });

  it('refuses a different amount paid out', () => {
    expect(checkCheckoutSwap(payment({ amount: 47_000_000n }), expected)).toBe(
      'it sends a different amount',
    );
  });

  it("refuses paying anywhere but Prydd's settlement account", () => {
    expect(checkCheckoutSwap(payment({ to: ata(key(), USDC) }), expected)).toBe(
      'it pays someone other than Prydd',
    );
  });

  it('refuses a payment the passkey does not sign', () => {
    expect(
      checkCheckoutSwap(payment({ signers: [key(), guard] }), expected),
    ).toBe('it is not signed by your passkey');
  });

  it('refuses a payout in a currency other than the network’s dollars', () => {
    expect(
      checkCheckoutSwap(payment(), {
        ...expected,
        executionCluster: 'mainnet-beta',
      }),
    ).toBe('it pays out a different currency');
  });

  it('refuses when this build names no settlement account', () => {
    expect(
      checkCheckoutSwap(payment(), { ...expected, settlementOwner: '' }),
    ).toBe('this checkout cannot pay from other assets');
  });

  it('refuses an ordinary Spend in place of a swap', () => {
    const spend = compile([
      buildSpend({
        addresses,
        request: {
          mint: USDC,
          amount: 48_000_000n,
          destination: settlementOwner,
          destinationTokenAccount: ata(settlementOwner, USDC),
        },
        route: {
          kind: 'spending-limit',
          policy: derivePolicyAddress(addresses.settings, 1n),
        },
        signers: [primary],
        decimals: 6,
        tokenProgram: TOKEN_PROGRAM_ID,
      }),
    ]);
    expect(checkCheckoutSwap(spend, expected)).toMatch(/^it is not a payment/);
  });

  it('refuses bytes that are not a transaction', () => {
    expect(checkCheckoutSwap('', expected)).not.toBeNull();
  });
});

describe('payments that use lookup tables', () => {
  const table = new AddressLookupTableAccount({
    key: key(),
    state: {
      deactivationSlot: BigInt('18446744073709551615'),
      lastExtendedSlot: 0,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      addresses: [ata(settlementOwner, USDC), JUPITER_PROGRAM_ID],
    },
  });
  const tx = () => payment({ lookupTables: [table] });
  const connection = (found: AddressLookupTableAccount | null) => ({
    getAddressLookupTable: (address: PublicKey) =>
      Promise.resolve({
        context: { slot: 1 },
        value: found && address.equals(found.key) ? found : null,
      }),
  });

  it('cannot be read without the tables', () => {
    expect(checkCheckoutSwap(tx(), expected)).toMatch(/^it is not a payment/);
  });

  it('passes once the tables are resolved', () => {
    expect(checkCheckoutSwap(tx(), expected, [table])).toBeNull();
  });

  it('reads the tables the payment names from the chain', async () => {
    const tables = await loadLookupTables(tx(), connection(table));
    expect(tables.map((t) => t.key.toBase58())).toEqual([table.key.toBase58()]);
    await expect(
      assertCheckoutSwap(tx(), expected, connection(table)),
    ).resolves.toBeUndefined();
  });

  it('refuses when a named table cannot be found', async () => {
    await expect(
      assertCheckoutSwap(tx(), expected, connection(null)),
    ).rejects.toThrow(/could not be found/);
  });
});
