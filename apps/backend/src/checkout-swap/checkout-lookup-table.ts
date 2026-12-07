import {
  AddressLookupTableProgram,
  PublicKey,
  SystemProgram,
  type TransactionInstruction,
} from '@solana/web3.js';
import {
  JUPITER_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  WRAPPED_SOL_MINT,
  associatedTokenAddress,
} from '@prydd/smart-account';

/** Anchor's event authority for Jupiter's v6 program. */
export const JUPITER_EVENT_AUTHORITY = new PublicKey(
  'D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf',
);

/** Jupiter spreads shared-account routes across this many authorities. */
const JUPITER_PROGRAM_AUTHORITIES = 8;

/**
 * The accounts every checkout-swap payment names that a lookup table can
 * carry, so each costs one byte instead of thirty-two.
 *
 * Only accounts the policy call passes along belong here. Signers and the
 * programs a transaction invokes directly (Squads, Compute Budget, the
 * associated token program) must be written out in full whatever tables it
 * uses, and the Account's own addresses differ for every shopper.
 */
export function checkoutLookupTableAddresses({
  usdcMint,
  settlementOwner,
}: {
  usdcMint: PublicKey;
  settlementOwner: PublicKey;
}): PublicKey[] {
  const authorities = Array.from(
    { length: JUPITER_PROGRAM_AUTHORITIES },
    (_, id) =>
      PublicKey.findProgramAddressSync(
        [Buffer.from('authority'), Buffer.from([id])],
        JUPITER_PROGRAM_ID,
      )[0],
  );
  return [
    JUPITER_PROGRAM_ID,
    JUPITER_EVENT_AUTHORITY,
    ...authorities,
    // Where a shared-accounts route holds the USDC it bought before paying
    // the vault, and the SOL most multi-venue routes pass through, one of
    // each per authority.
    ...[usdcMint, WRAPPED_SOL_MINT].flatMap((mint) =>
      authorities.map((authority) =>
        associatedTokenAddress(authority, mint, TOKEN_PROGRAM_ID),
      ),
    ),
    TOKEN_PROGRAM_ID,
    TOKEN_2022_PROGRAM_ID,
    SystemProgram.programId,
    usdcMint,
    associatedTokenAddress(settlementOwner, usdcMint, TOKEN_PROGRAM_ID),
    // Named only when the fee payer opens the settlement account.
    settlementOwner,
  ];
}

/** Addresses per extension, so each transaction stays under the packet size. */
const ADDRESSES_PER_EXTEND = 20;

/**
 * The transactions that create a table holding `addresses`, in order: the
 * first creates it and starts filling it, the rest extend it. Entries become
 * usable one slot after the transaction that added them lands.
 */
export function createCheckoutLookupTable({
  authority,
  payer,
  recentSlot,
  addresses,
}: {
  authority: PublicKey;
  payer: PublicKey;
  recentSlot: number;
  addresses: PublicKey[];
}): { address: PublicKey; transactions: TransactionInstruction[][] } {
  const [create, address] = AddressLookupTableProgram.createLookupTable({
    authority,
    payer,
    recentSlot,
  });
  const extensions = extendCheckoutLookupTable({
    address,
    authority,
    payer,
    addresses,
  });
  const [first = [], ...rest] = extensions;
  return { address, transactions: [[create, ...first], ...rest] };
}

/** One transaction per chunk of `addresses` added to an existing table. */
export function extendCheckoutLookupTable({
  address,
  authority,
  payer,
  addresses,
}: {
  address: PublicKey;
  authority: PublicKey;
  payer: PublicKey;
  addresses: PublicKey[];
}): TransactionInstruction[][] {
  const transactions: TransactionInstruction[][] = [];
  for (let i = 0; i < addresses.length; i += ADDRESSES_PER_EXTEND) {
    transactions.push([
      AddressLookupTableProgram.extendLookupTable({
        lookupTable: address,
        authority,
        payer,
        addresses: addresses.slice(i, i + ADDRESSES_PER_EXTEND),
      }),
    ]);
  }
  return transactions;
}
