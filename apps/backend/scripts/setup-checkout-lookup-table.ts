/**
 * Creates Prydd's lookup table for checkout swaps: the accounts every
 * "pay with any token" payment names, so each costs one byte on the wire
 * instead of thirty-two. The backend uses it once CHECKOUT_LOOKUP_TABLE_ADDRESS
 * names it.
 *
 * Reads only, by default: prints the table's address, what goes in it, the
 * rent and the unsigned transaction, and sends nothing. --execute sends it and
 * spends SOL from the payer, so run that only once the plan has been checked.
 *
 *   HELIUS_RPC_URL=... EXPO_PUBLIC_USDC_MINT_ADDRESS=... \
 *     npx ts-node scripts/setup-checkout-lookup-table.ts \
 *       --settlement-owner <public key> --authority <public key>
 *
 *   ... --execute --payer-keypair <keypair.json>
 *   ... --extend <table address>   adds only the addresses it lacks
 *
 * The payer is also the table's authority: only it can extend the table
 * later. Entries can be added but never changed, so a payment built against
 * the table reads the same accounts for as long as the table exists.
 */
import { readFileSync } from 'node:fs';

import {
  Connection,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';

import {
  checkoutLookupTableAddresses,
  createCheckoutLookupTable,
  extendCheckoutLookupTable,
} from '../src/checkout-swap/checkout-lookup-table';

const MAX_TRANSACTION_BYTES = 1232;
/** A table's header before its addresses. */
const LOOKUP_TABLE_META_BYTES = 56;

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

function required(name: string, value: string | undefined): string {
  if (!value) throw new Error(`${name} is required. Nothing was sent.`);
  return value;
}

async function main(): Promise<void> {
  const execute = process.argv.includes('--execute');
  const rpc = new Connection(
    required('HELIUS_RPC_URL', process.env.HELIUS_RPC_URL),
    'confirmed',
  );
  const usdcMint = new PublicKey(
    required(
      'EXPO_PUBLIC_USDC_MINT_ADDRESS',
      process.env.EXPO_PUBLIC_USDC_MINT_ADDRESS,
    ),
  );
  const settlementOwner = new PublicKey(
    required('--settlement-owner', arg('settlement-owner')),
  );

  let payer: Keypair | null = null;
  if (execute) {
    const file = required(
      '--payer-keypair (with --execute)',
      arg('payer-keypair'),
    );
    payer = Keypair.fromSecretKey(
      Uint8Array.from(JSON.parse(readFileSync(file, 'utf8')) as number[]),
    );
  }
  const authority =
    payer?.publicKey ??
    new PublicKey(required('--authority (or --execute)', arg('authority')));

  const wanted = checkoutLookupTableAddresses({ usdcMint, settlementOwner });
  const extending = arg('extend');
  const existing = extending
    ? (await rpc.getAddressLookupTable(new PublicKey(extending))).value
    : null;
  if (extending && !existing) {
    throw new Error(`No lookup table at ${extending}. Nothing was sent.`);
  }
  if (existing && !existing.state.authority?.equals(authority)) {
    throw new Error(
      `${authority.toBase58()} is not the table's authority. Nothing was sent.`,
    );
  }
  const present = new Set(
    (existing?.state.addresses ?? []).map((k) => k.toBase58()),
  );
  const addresses = wanted.filter((k) => !present.has(k.toBase58()));

  let address: PublicKey;
  let transactions: TransactionInstruction[][];
  if (existing) {
    address = existing.key;
    transactions = extendCheckoutLookupTable({
      address,
      authority,
      payer: authority,
      addresses,
    });
  } else {
    const created = createCheckoutLookupTable({
      authority,
      payer: authority,
      recentSlot: await rpc.getSlot('finalized'),
      addresses,
    });
    address = created.address;
    transactions = created.transactions;
  }

  const { blockhash } = await rpc.getLatestBlockhash('confirmed');
  const compile = (instructions: TransactionInstruction[], hash: string) =>
    new VersionedTransaction(
      new TransactionMessage({
        payerKey: authority,
        recentBlockhash: hash,
        instructions,
      }).compileToV0Message(),
    );
  const planned = transactions.map((instructions) =>
    compile(instructions, blockhash),
  );
  const entries = present.size + addresses.length;
  const rent = await rpc.getMinimumBalanceForRentExemption(
    LOOKUP_TABLE_META_BYTES + entries * 32,
  );
  const rentBefore = existing
    ? await rpc.getMinimumBalanceForRentExemption(
        LOOKUP_TABLE_META_BYTES + present.size * 32,
      )
    : 0;
  console.log(
    JSON.stringify(
      {
        mode: execute ? 'execute' : 'dry run: nothing is sent',
        table: address.toBase58(),
        authority: authority.toBase58(),
        alreadyPresent: present.size,
        adding: addresses.map((k) => k.toBase58()),
        rentLamports: rent - rentBefore,
        transactions: planned.map((tx) => ({
          bytes: tx.serialize().length,
          unsignedBase64: Buffer.from(tx.serialize()).toString('base64'),
        })),
      },
      null,
      2,
    ),
  );
  if (planned.some((tx) => tx.serialize().length > MAX_TRANSACTION_BYTES)) {
    throw new Error('A transaction is too large to send. Nothing was sent.');
  }
  if (!execute || !payer) return;

  // In order, each confirmed before the next: an extension needs the table
  // the first transaction creates.
  for (const instructions of transactions) {
    const latest = await rpc.getLatestBlockhash('confirmed');
    const transaction = compile(instructions, latest.blockhash);
    transaction.sign([payer]);
    const signature = await rpc.sendTransaction(transaction);
    const confirmed = await rpc.confirmTransaction(
      { signature, ...latest },
      'confirmed',
    );
    if (confirmed.value.err) {
      throw new Error(
        `Transaction ${signature} failed: ${JSON.stringify(confirmed.value.err)}`,
      );
    }
    console.log(`sent ${signature}`);
  }
  console.log(`CHECKOUT_LOOKUP_TABLE_ADDRESS=${address.toBase58()}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
