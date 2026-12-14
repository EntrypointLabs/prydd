import './bufferPolyfill';
import { Buffer } from 'buffer';
import {
  associatedTokenAddress,
  describeTransaction,
  TOKEN_PROGRAM_ID,
} from '@prydd/smart-account';
import {
  AddressLookupTableAccount,
  Connection,
  PublicKey,
  VersionedTransaction,
} from '@solana/web3.js';
import { solanaRpcUrl } from '../lib/config';
import { USDC_MINT } from '../lib/usdc';
import { CheckoutSpendMismatchError } from './verifySpend';

export interface ExpectedCheckoutSwap {
  /** The key asked to sign, which must be one the payment counts. */
  signerAddress: string;
  executionCluster: string;
  /** The amount on the confirmation sheet, in USDC's smallest units. */
  usdcSettlementRaw: string;
  /** Owner of Prydd's pooled settlement account, from this page's own build. */
  settlementOwner: string;
  /** The asset the shopper chose, and the most of it the order may take. */
  payWith: { mint: string; amountRaw: string };
}

/**
 * Returns the reason a payment from another asset does not match what the
 * shopper chose, or null when it does.
 *
 * The backend builds the swap from its own quote, so the page holds it to
 * what the shopper saw: the asset they picked, no more of it than the amount
 * shown, exactly the order's dollars paid out, and paid only into Prydd's
 * settlement account. That address is baked into this page, not taken from
 * the backend, which is the party being checked.
 */
export function checkCheckoutSwap(
  unsignedTxBase64: string,
  expected: ExpectedCheckoutSwap,
  lookupTables: readonly AddressLookupTableAccount[] = [],
): string | null {
  const usdc = USDC_MINT[expected.executionCluster];
  if (!usdc) return 'it is for a network this checkout does not pay on';

  let settlementAccount: PublicKey;
  try {
    settlementAccount = associatedTokenAddress(
      new PublicKey(expected.settlementOwner),
      new PublicKey(usdc),
      TOKEN_PROGRAM_ID,
    );
  } catch {
    return 'this checkout cannot pay from other assets';
  }

  let keys: PublicKey[];
  try {
    keys = VersionedTransaction.deserialize(
      Buffer.from(unsignedTxBase64, 'base64'),
    ).message.staticAccountKeys;
  } catch {
    return 'it could not be read';
  }

  let lastReason = 'it is not a payment';
  for (const vault of keys) {
    const description = describeTransaction(unsignedTxBase64, {
      addresses: { vault },
      lookupTables,
    });
    if (description.kind !== 'checkout-swap') {
      if (description.kind === 'unknown') lastReason = description.reason;
      continue;
    }
    if (
      !description.signers.some((s) => s.toBase58() === expected.signerAddress)
    ) {
      return 'it is not signed by your passkey';
    }
    if (description.payment.mint.toBase58() !== usdc) {
      return 'it pays out a different currency';
    }
    if (description.payment.amount !== BigInt(expected.usdcSettlementRaw)) {
      return 'it sends a different amount';
    }
    if (!description.payment.to.equals(settlementAccount)) {
      return 'it pays someone other than Prydd';
    }
    if (description.inputMint.toBase58() !== expected.payWith.mint) {
      return 'it pays from a different asset than the one you chose';
    }
    if (description.amountIn > BigInt(expected.payWith.amountRaw)) {
      return 'it takes more than the amount shown';
    }
    return null;
  }
  return `it is not a payment (${lastReason})`;
}

/**
 * Reads the lookup tables a payment references from the chain. Every swap
 * route uses them, and they are read from Solana rather than taken from the
 * backend, which is the party being checked.
 */
export async function loadLookupTables(
  unsignedTxBase64: string,
  connection: Pick<Connection, 'getAddressLookupTable'>,
): Promise<AddressLookupTableAccount[]> {
  let lookups;
  try {
    lookups = VersionedTransaction.deserialize(
      Buffer.from(unsignedTxBase64, 'base64'),
    ).message.addressTableLookups;
  } catch {
    return [];
  }
  return Promise.all(
    lookups.map(async ({ accountKey }) => {
      const { value } = await connection.getAddressLookupTable(accountKey);
      if (!value) {
        throw new CheckoutSpendMismatchError(
          'it uses an address list that could not be found',
        );
      }
      return value;
    }),
  );
}

export async function assertCheckoutSwap(
  unsignedTxBase64: string,
  expected: ExpectedCheckoutSwap,
  connection: Pick<Connection, 'getAddressLookupTable'> = new Connection(
    solanaRpcUrl(expected.executionCluster),
    'confirmed',
  ),
): Promise<void> {
  const lookupTables = await loadLookupTables(unsignedTxBase64, connection);
  const reason = checkCheckoutSwap(unsignedTxBase64, expected, lookupTables);
  if (reason) throw new CheckoutSpendMismatchError(reason);
}
