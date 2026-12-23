import { getBase58Decoder } from '@solana/kit';
import type { ConfigService } from '@nestjs/config';
import {
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import {
  ABOVE_LIMIT_PROGRAM_ALLOWLIST,
  associatedTokenAddress,
  deriveAccountAddresses,
  describeTransaction,
  JUPITER_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  WRAPPED_SOL_MINT,
} from '@prydd/smart-account';

import type { SquadsAccountStore } from '../account/account.interface';
import type { PreparedTxStore } from '../prepared/prepared-tx.interface';
import type { SettlementAuthoritySigner } from '../settlement/settlement-authority.interface';
import {
  AccountNeedsUpdateError,
  NoSwapRouteError,
  SwapMismatchError,
  SwapPayoutUnavailableError,
  SwapPriceMovedError,
  SwapQuoteExpiredError,
  SwapUnavailableError,
} from './swap.errors';
import type { JarSharesService } from '../earn/jar-shares';
import type { PlusService } from '../plus/plus.service';
import type { SwapPayee } from './swap-payees';
import type {
  SwapChain,
  SwapPrice,
  SwapProvider,
  SwapRecord,
} from './swap.interface';
import { SwapService } from './swap.service';

const USDC = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
const BLOCKHASH = 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k';
const SETTINGS_SEED = 11n;
const addresses = deriveAccountAddresses(SETTINGS_SEED);
const key = () => Keypair.generate().publicKey;

const primary = Keypair.generate();
const approval = Keypair.generate();
const feePayer = Keypair.generate();

/** A `shared_accounts_route` shaped the way Jupiter's API returns one. */
function jupiterRoute(
  sourceMint: PublicKey,
  destinationMint: PublicKey,
  amountIn: bigint,
  quotedOut: bigint,
  venueAccounts: PublicKey[] = [key()],
): TransactionInstruction {
  const tail = Buffer.alloc(19);
  tail.writeBigUInt64LE(amountIn, 0);
  tail.writeBigUInt64LE(quotedOut, 8);
  tail.writeUInt16LE(50, 16);
  const ata = (mint: PublicKey) =>
    associatedTokenAddress(addresses.vault, mint, TOKEN_PROGRAM_ID);
  const fixed: [PublicKey, boolean, boolean][] = [
    [TOKEN_PROGRAM_ID, false, false],
    [key(), false, false],
    [addresses.vault, true, false],
    [ata(sourceMint), false, true],
    [key(), false, true],
    [key(), false, true],
    [ata(destinationMint), false, true],
    [sourceMint, false, false],
    [destinationMint, false, false],
    [JUPITER_PROGRAM_ID, false, false],
    [JUPITER_PROGRAM_ID, false, false],
    [key(), false, false],
    [JUPITER_PROGRAM_ID, false, false],
    ...venueAccounts.map((account): [PublicKey, boolean, boolean] => [
      account,
      false,
      true,
    ]),
  ];
  return new TransactionInstruction({
    programId: JUPITER_PROGRAM_ID,
    data: Buffer.concat([
      Buffer.from('c1209b3341d69c81', 'hex'),
      Buffer.from([3, 1, 0, 0, 0, 7, 100, 0, 1]),
      tail,
    ]),
    keys: fixed.map(([pubkey, isSigner, isWritable]) => ({
      pubkey,
      isSigner,
      isWritable,
    })),
  });
}

function setUp({
  env = {},
  allowed = [...ABOVE_LIMIT_PROGRAM_ALLOWLIST],
  existing = [] as PublicKey[],
  unsignable = 'none' as 'none' | 'multi-hop' | 'every' | 'whirlpool',
  runs = [] as ('price-moved' | 'fails')[],
  payee = null as SwapPayee | null,
  plusMember = false,
  heldByJars,
  signsApart = false,
  recordFails = false,
  priced = () => 1_440_000_000n,
}: {
  env?: Record<string, unknown>;
  allowed?: PublicKey[];
  existing?: PublicKey[];
  /** Which routes name the vault among a venue's accounts. */
  unsignable?: 'none' | 'multi-hop' | 'every' | 'whirlpool';
  /** How each run of a swap against the chain ends, in order; then they pass. */
  runs?: ('price-moved' | 'fails')[];
  /** The payout order `payout-order` resolves to, for the Consumer only. */
  payee?: SwapPayee | null;
  /** Whether the Consumer is on Prydd Plus. */
  plusMember?: boolean;
  heldByJars?: { mint?: string };
  /** Whether the fee payer can sign without sending, as the real one can. */
  signsApart?: boolean;
  /** Whether saving the swap's label fails. */
  recordFails?: boolean;
  /** What each amount in buys, for tests where the amount matters. */
  priced?: (inputMint: string, amountIn: bigint) => bigint;
} = {}) {
  const values: Record<string, unknown> = {
    SOLANA_CLUSTER: 'mainnet',
    SWAP_KILLSWITCH: false,
    ...env,
  };
  const config = { get: (name: string) => values[name] } as ConfigService;

  const kept = new Map<string, unknown>();
  const prepared: PreparedTxStore = {
    set: (k, v) => Promise.resolve(void kept.set(k, v)),
    claim: (k, v) => Promise.resolve(!kept.has(k) && Boolean(kept.set(k, v))),
    get: <T>(k: string) => Promise.resolve((kept.get(k) as T) ?? null),
    delete: (k) => Promise.resolve(void kept.delete(k)),
  };

  const store = {
    findByUserId: (userId: string) =>
      Promise.resolve(
        userId === 'consumer'
          ? {
              userId,
              settingsSeed: SETTINGS_SEED,
              settingsAddress: addresses.settings.toBase58(),
              vaultAddress: addresses.vault.toBase58(),
              primarySigner: primary.publicKey.toBase58(),
              approvalSigner: approval.publicKey.toBase58(),
              approvalSubOrgId: 'sub-org',
            }
          : null,
      ),
  } as unknown as SquadsAccountStore;

  const provider: SwapProvider = {
    name: 'fake',
    quote: (params) => {
      const venue = params.directOnly
        ? 'Direct'
        : params.excludeVenues?.includes('Whirlpool')
          ? 'Raydium'
          : 'Whirlpool';
      return Promise.resolve<SwapPrice>({
        inputMint: params.inputMint,
        outputMint: params.outputMint,
        amountInRaw: params.amountInRaw,
        amountOutRaw: priced(
          params.inputMint,
          BigInt(params.amountInRaw),
        ).toString(),
        slippageBps: params.slippageBps,
        venue,
        venues: [venue],
        providerQuote: { directOnly: params.directOnly === true },
      });
    },
    route: (price) =>
      Promise.resolve({
        instruction: jupiterRoute(
          new PublicKey(price.inputMint),
          new PublicKey(price.outputMint),
          BigInt(price.amountInRaw),
          BigInt(price.amountOutRaw),
          unsignable === 'every' ||
            (unsignable === 'whirlpool' && price.venue === 'Whirlpool') ||
            (unsignable === 'multi-hop' &&
              !(price.providerQuote as { directOnly: boolean }).directOnly)
            ? [addresses.vault]
            : undefined,
        ),
        lookupTables: [],
      }),
  };

  const chain: SwapChain = {
    feePayer: feePayer.publicKey.toBase58(),
    tokenProgramFor: () => Promise.resolve(TOKEN_PROGRAM_ID),
    decimalsFor: (mint) =>
      Promise.resolve(mint.equals(WRAPPED_SOL_MINT) ? 9 : 6),
    exists: (asked) =>
      Promise.resolve(asked.map((a) => existing.some((e) => e.equals(a)))),
    allowedPrograms: () => Promise.resolve(allowed),
    lookupTables: () => Promise.resolve([]),
    draft: ({ instructions }) =>
      Buffer.from(
        new VersionedTransaction(
          new TransactionMessage({
            payerKey: feePayer.publicKey,
            recentBlockhash: BLOCKHASH,
            instructions,
          }).compileToV0Message(),
        ).serialize(),
      ).toString('base64'),
    compile: ({ instructions }) => {
      const outcome = runs.shift();
      if (outcome === 'price-moved') {
        return Promise.reject(new SwapPriceMovedError('moved'));
      }
      if (outcome === 'fails') {
        return Promise.reject(new NoSwapRouteError('would not run'));
      }
      const message = new TransactionMessage({
        payerKey: feePayer.publicKey,
        recentBlockhash: BLOCKHASH,
        instructions,
      }).compileToV0Message();
      return Promise.resolve({
        unsignedTxBase64: Buffer.from(
          new VersionedTransaction(message).serialize(),
        ).toString('base64'),
        messageBase64: Buffer.from(message.serialize()).toString('base64'),
        blockhash: BLOCKHASH,
        lastValidBlockHeight: 1,
      });
    },
  };

  const sent: string[] = [];
  const steps: string[] = [];
  const authority: SettlementAuthoritySigner = {
    address: feePayer.publicKey.toBase58(),
    signAndSend: (wire) => {
      steps.push('send');
      sent.push(wire);
      return Promise.resolve('signature');
    },
    ...(signsApart
      ? {
          signTransaction: (wire: string) =>
            Promise.resolve(sign(wire, [feePayer])),
        }
      : {}),
  };

  const recorded: SwapRecord[] = [];
  return {
    service: new SwapService(
      config,
      store,
      provider,
      chain,
      authority,
      prepared,
      {
        record: (swap) => {
          steps.push('record');
          if (recordFails) return Promise.reject(new Error('database down'));
          recorded.push(swap);
          return Promise.resolve();
        },
      },
      {
        forOrder: (userId, orderId) =>
          Promise.resolve(
            userId === 'consumer' && orderId === 'payout-order' ? payee : null,
          ),
      },
      {
        isMember: () => Promise.resolve(plusMember),
      } as unknown as PlusService,
      {
        assertMovable: (_: string, mint: string) =>
          mint === heldByJars?.mint
            ? Promise.reject(new Error('JAR_SHARES'))
            : Promise.resolve(),
      } as unknown as JarSharesService,
    ),
    kept,
    sent,
    recorded,
    steps,
  };
}

const usdcToSol = {
  inputMint: USDC.toBase58(),
  outputMint: WRAPPED_SOL_MINT.toBase58(),
  amountRaw: '100000000',
};

function sign(unsignedTxBase64: string, signers: Keypair[]): string {
  const tx = VersionedTransaction.deserialize(
    Buffer.from(unsignedTxBase64, 'base64'),
  );
  tx.sign(signers);
  return Buffer.from(tx.serialize()).toString('base64');
}

const solToUsdc = {
  inputMint: WRAPPED_SOL_MINT.toBase58(),
  outputMint: USDC.toBase58(),
  amountRaw: '1000000000',
};

describe('SwapService', () => {
  describe('a swap that pays out its proceeds', () => {
    const partner = Keypair.generate().publicKey;
    const payee: SwapPayee = {
      to: partner.toBase58(),
      mint: USDC.toBase58(),
      decimals: 6,
      amountRaw: '1400000000',
    };

    it('pays the partner the deposit its order is waiting for', async () => {
      const { service } = setUp({ payee });
      const quote = await service.quote('consumer', {
        ...solToUsdc,
        payout: true,
      });
      const prepared = await service.prepare(
        'consumer',
        quote.quoteId,
        'payout-order',
      );
      const described = describeTransaction(prepared.unsignedTxBase64, {
        addresses,
      });
      if (described.kind !== 'swap') throw new Error(JSON.stringify(described));
      expect(described.payment?.to.toBase58()).toBe(partner.toBase58());
      expect(described.payment?.amount).toBe(1_400_000_000n);
      expect(described.payment?.mint.toBase58()).toBe(USDC.toBase58());
    });

    it('makes no payment unless an order is named', async () => {
      const { service } = setUp({ payee });
      const quote = await service.quote('consumer', {
        ...solToUsdc,
        payout: true,
      });
      const prepared = await service.prepare('consumer', quote.quoteId);
      const described = describeTransaction(prepared.unsignedTxBase64, {
        addresses,
      });
      if (described.kind !== 'swap') throw new Error('not a swap');
      expect(described.payment).toBeNull();
    });

    it('will not pay out from a price that was not made for it', async () => {
      const { service } = setUp({ payee });
      const quote = await service.quote('consumer', solToUsdc);
      await expect(
        service.prepare('consumer', quote.quoteId, 'payout-order'),
      ).rejects.toBeInstanceOf(SwapPayoutUnavailableError);
    });

    it('will not pay an order that is not waiting for this Consumer', async () => {
      const { service } = setUp({ payee: null });
      const quote = await service.quote('consumer', {
        ...solToUsdc,
        payout: true,
      });
      await expect(
        service.prepare('consumer', quote.quoteId, 'payout-order'),
      ).rejects.toBeInstanceOf(SwapPayoutUnavailableError);
    });

    it('will not pay out in a currency the swap does not buy', async () => {
      const { service } = setUp({
        payee: { ...payee, mint: Keypair.generate().publicKey.toBase58() },
      });
      const quote = await service.quote('consumer', {
        ...solToUsdc,
        payout: true,
      });
      await expect(
        service.prepare('consumer', quote.quoteId, 'payout-order'),
      ).rejects.toBeInstanceOf(SwapPayoutUnavailableError);
    });

    it('will not price a payout in native SOL', async () => {
      const { service } = setUp();
      await expect(
        service.quote('consumer', { ...usdcToSol, payout: true }),
      ).rejects.toBeInstanceOf(NoSwapRouteError);
    });
  });

  it('quotes the least a swap can settle at, not only the price', async () => {
    const { service } = setUp();
    const quote = await service.quote('consumer', usdcToSol);
    expect(quote).toMatchObject({
      amountInRaw: '100000000',
      amountOutRaw: '1440000000',
      minAmountOutRaw: '1432800000',
      slippageBps: 50,
      venue: 'Whirlpool',
    });
  });

  it.each([
    ['the kill switch is set', { SWAP_KILLSWITCH: true }],
    ['the backend is on devnet', { SOLANA_CLUSTER: 'devnet' }],
  ])('is unavailable while %s', async (_, env) => {
    const { service } = setUp({ env });
    await expect(service.quote('consumer', usdcToSol)).rejects.toBeInstanceOf(
      SwapUnavailableError,
    );
  });

  it('quotes a single-venue route when the best one could not be signed', async () => {
    const { service } = setUp({ unsignable: 'multi-hop' });
    await expect(service.quote('consumer', usdcToSol)).resolves.toMatchObject({
      venue: 'Direct',
    });
  });

  it("routes around a venue that wants the vault's signature", async () => {
    const { service } = setUp({ unsignable: 'whirlpool' });
    await expect(service.quote('consumer', usdcToSol)).resolves.toMatchObject({
      venue: 'Raydium',
    });
  });

  it('routes around a venue that has already moved off its price', async () => {
    const { service } = setUp({ runs: ['price-moved'] });
    await expect(service.quote('consumer', usdcToSol)).resolves.toMatchObject({
      venue: 'Raydium',
    });
  });

  it('still prices a swap that would not run, such as one past the balance', async () => {
    const { service } = setUp({ runs: ['fails'] });
    await expect(service.quote('consumer', usdcToSol)).resolves.toMatchObject({
      venue: 'Whirlpool',
    });
  });

  it('says the price moved when it moves between the quote and the swap', async () => {
    const { service } = setUp({ runs: [undefined as never, 'price-moved'] });
    const { quoteId } = await service.quote('consumer', usdcToSol);
    await expect(service.prepare('consumer', quoteId)).rejects.toBeInstanceOf(
      SwapPriceMovedError,
    );
  });

  it('quotes nothing when no route could be signed', async () => {
    const { service } = setUp({ unsignable: 'every' });
    await expect(service.quote('consumer', usdcToSol)).rejects.toBeInstanceOf(
      NoSwapRouteError,
    );
  });

  it('prepares the swap the device will recognise as the one quoted', async () => {
    const { service } = setUp({
      existing: [
        associatedTokenAddress(addresses.vault, USDC, TOKEN_PROGRAM_ID),
      ],
    });
    const quote = await service.quote('consumer', usdcToSol);
    const prepared = await service.prepare('consumer', quote.quoteId);

    const described = describeTransaction(prepared.unsignedTxBase64, {
      addresses,
    });
    expect(described).toMatchObject({
      kind: 'swap',
      outputMint: 'SOL',
      amountIn: 100_000_000n,
      quotedAmountOut: 1_440_000_000n,
      slippageBps: 50,
      // The fee payer opened the wrapped SOL account the swap then closes.
      refundsRent: true,
    });
    if (described.kind !== 'swap') throw new Error('unreachable');
    expect(described.inputMint.toString()).toBe(USDC.toBase58());
    expect(described.signers.map(String)).toEqual([
      primary.publicKey.toBase58(),
      approval.publicKey.toBase58(),
    ]);
  });

  it('takes no rent back when the wrapped SOL account was already there', async () => {
    const { service } = setUp({
      existing: [
        associatedTokenAddress(addresses.vault, USDC, TOKEN_PROGRAM_ID),
        associatedTokenAddress(
          addresses.vault,
          WRAPPED_SOL_MINT,
          TOKEN_PROGRAM_ID,
        ),
      ],
    });
    const quote = await service.quote('consumer', usdcToSol);
    const prepared = await service.prepare('consumer', quote.quoteId);
    expect(
      describeTransaction(prepared.unsignedTxBase64, { addresses }),
    ).toMatchObject({ kind: 'swap', refundsRent: false });
  });

  it('wraps SOL when SOL is what is paid', async () => {
    const { service } = setUp();
    const quote = await service.quote('consumer', {
      inputMint: WRAPPED_SOL_MINT.toBase58(),
      outputMint: USDC.toBase58(),
      amountRaw: '1000000000',
    });
    const prepared = await service.prepare('consumer', quote.quoteId);
    expect(
      describeTransaction(prepared.unsignedTxBase64, { addresses }),
    ).toMatchObject({
      kind: 'swap',
      inputMint: 'SOL',
      amountIn: 1_000_000_000n,
      refundsRent: true,
    });
  });

  it("will not prepare another Consumer's quote", async () => {
    const { service } = setUp();
    const quote = await service.quote('consumer', usdcToSol);
    await expect(
      service.prepare('someone-else', quote.quoteId),
    ).rejects.toBeInstanceOf(SwapQuoteExpiredError);
  });

  it('will not prepare a price that has expired', async () => {
    const { service, kept } = setUp();
    const quote = await service.quote('consumer', usdcToSol);
    const stored = kept.get(`swap-quote:${quote.quoteId}`) as {
      expiresAt: number;
    };
    stored.expiresAt = Math.floor(Date.now() / 1000) - 1;
    await expect(
      service.prepare('consumer', quote.quoteId),
    ).rejects.toBeInstanceOf(SwapQuoteExpiredError);
  });

  describe('asked for what to receive', () => {
    const SOL_PRICE = 150n;
    /** 150 USDC to the SOL, 0.3% worse in each direction, worse with size. */
    const market = (inputMint: string, amountIn: bigint) => {
      const even =
        inputMint === USDC.toBase58()
          ? (amountIn * 1_000n) / SOL_PRICE
          : (amountIn * SOL_PRICE) / 1_000n;
      return (even * 9_970n) / 10_000n;
    };
    const wanted = 1_000_000_000n;
    const buyOneSol = {
      inputMint: USDC.toBase58(),
      outputMint: WRAPPED_SOL_MINT.toBase58(),
      receiveRaw: wanted.toString(),
    };

    it('pays enough that the least it can settle at covers the amount', async () => {
      const { service } = setUp({ priced: market });
      const quote = await service.quote('consumer', buyOneSol);
      expect(BigInt(quote.minAmountOutRaw)).toBeGreaterThanOrEqual(wanted);
      expect(BigInt(quote.minAmountOutRaw)).toBeLessThan(
        (wanted * 101n) / 100n,
      );
      expect(BigInt(quote.amountInRaw)).toBeGreaterThan(150_000_000n);
      expect(BigInt(quote.amountInRaw)).toBeLessThan(152_500_000n);
    });

    it('covers the fee as well when one is charged', async () => {
      const { service } = setUp({ priced: market });
      const quote = await service.quote('consumer', {
        inputMint: WRAPPED_SOL_MINT.toBase58(),
        outputMint: USDC.toBase58(),
        receiveRaw: '50000000',
        fee: true,
      });
      expect(quote.feeRaw).toBeDefined();
      expect(
        BigInt(quote.minAmountOutRaw) - BigInt(quote.feeRaw!),
      ).toBeGreaterThanOrEqual(50_000_000n);
    });

    it('prepares the swap it priced', async () => {
      const { service } = setUp({ priced: market });
      const quote = await service.quote('consumer', buyOneSol);
      const { unsignedTxBase64 } = await service.prepare(
        'consumer',
        quote.quoteId,
      );
      expect(
        describeTransaction(unsignedTxBase64, { addresses }),
      ).toMatchObject({ kind: 'swap', amountIn: BigInt(quote.amountInRaw) });
    });

    it('quotes nothing when no amount buys it', async () => {
      const { service } = setUp({ priced: () => 1_000n });
      await expect(service.quote('consumer', buyOneSol)).rejects.toBeInstanceOf(
        NoSwapRouteError,
      );
    });
  });

  describe('the swap fee', () => {
    const feeWallet = feePayer.publicKey.toBase58();

    it('takes half a percent of the least the swap settles at', async () => {
      const { service } = setUp({});
      const quote = await service.quote('consumer', {
        ...solToUsdc,
        fee: true,
      });

      expect(quote.feeRaw).toBe(
        ((BigInt(quote.minAmountOutRaw) * 50n) / 10_000n).toString(),
      );
      expect(quote.feeTo).toBe(feeWallet);
      const prepared = await service.prepare('consumer', quote.quoteId);
      const described = describeTransaction(prepared.unsignedTxBase64, {
        addresses,
      });
      if (described.kind !== 'swap') throw new Error('not a swap');
      expect(described.payment?.to.toBase58()).toBe(feeWallet);
      expect(described.payment?.mint.toBase58()).toBe(USDC.toBase58());
      expect(described.payment?.amount.toString()).toBe(quote.feeRaw);
    });

    it('pays the configured fee wallet, not the signer, and records what was kept', async () => {
      const elsewhere = Keypair.generate().publicKey.toBase58();
      const { service, kept } = setUp({ env: { SWAP_FEE_WALLET: elsewhere } });
      const quote = await service.quote('consumer', {
        ...solToUsdc,
        fee: true,
      });

      expect(quote.feeTo).toBe(elsewhere);
      const prepared = await service.prepare('consumer', quote.quoteId);
      const described = describeTransaction(prepared.unsignedTxBase64, {
        addresses,
      });
      if (described.kind !== 'swap') throw new Error('not a swap');
      expect(described.payment?.to.toBase58()).toBe(elsewhere);
      const record = [...kept.values()].find(
        (v) => (v as { amountOutRaw?: string }).amountOutRaw,
      ) as { amountOutRaw: string };
      expect(
        (BigInt(record.amountOutRaw) + BigInt(quote.feeRaw ?? 0)).toString(),
      ).toBe(quote.amountOutRaw);
    });

    it('takes a quarter of a percent from a Prydd Plus member', async () => {
      const { service } = setUp({ plusMember: true });
      const quote = await service.quote('consumer', {
        ...solToUsdc,
        fee: true,
        plusFee: true,
      });

      expect(quote.feeRaw).toBe(
        ((BigInt(quote.minAmountOutRaw) * 25n) / 10_000n).toString(),
      );
      const prepared = await service.prepare('consumer', quote.quoteId);
      const described = describeTransaction(prepared.unsignedTxBase64, {
        addresses,
      });
      if (described.kind !== 'swap') throw new Error('not a swap');
      expect(described.payment?.amount.toString()).toBe(quote.feeRaw);
    });

    it('keeps the full fee for a member on a build that cannot check the lower one', async () => {
      const { service } = setUp({ plusMember: true });
      const quote = await service.quote('consumer', {
        ...solToUsdc,
        fee: true,
      });

      expect(quote.feeRaw).toBe(
        ((BigInt(quote.minAmountOutRaw) * 50n) / 10_000n).toString(),
      );
    });

    it('keeps the full fee for someone not on Plus', async () => {
      const { service } = setUp({ plusMember: false });
      const quote = await service.quote('consumer', {
        ...solToUsdc,
        fee: true,
        plusFee: true,
      });

      expect(quote.feeRaw).toBe(
        ((BigInt(quote.minAmountOutRaw) * 50n) / 10_000n).toString(),
      );
    });

    it('charges nothing to a build that did not ask', async () => {
      const { service } = setUp({});
      const quote = await service.quote('consumer', solToUsdc);

      expect(quote.feeRaw).toBeUndefined();
      const prepared = await service.prepare('consumer', quote.quoteId);
      const described = describeTransaction(prepared.unsignedTxBase64, {
        addresses,
      });
      if (described.kind !== 'swap') throw new Error('not a swap');
      expect(described.payment).toBeNull();
    });

    it('charges nothing when the swap ends in SOL', async () => {
      const { service } = setUp({});
      const quote = await service.quote('consumer', {
        ...usdcToSol,
        fee: true,
      });

      expect(quote.feeRaw).toBeUndefined();
    });

    it('leaves a payout to the partner alone', async () => {
      const payee: SwapPayee = {
        to: Keypair.generate().publicKey.toBase58(),
        mint: USDC.toBase58(),
        decimals: 6,
        amountRaw: '1400000000',
      };
      const { service } = setUp({ payee });
      const quote = await service.quote('consumer', {
        ...solToUsdc,
        payout: true,
        fee: true,
      });

      expect(quote.feeRaw).toBeUndefined();
    });
  });

  describe('an Account provisioned before Swap', () => {
    const BEFORE_SWAP = ABOVE_LIMIT_PROGRAM_ALLOWLIST.filter(
      (program) => !program.equals(JUPITER_PROGRAM_ID),
    );

    async function preparedSwap(request = usdcToSol) {
      const context = setUp({ allowed: BEFORE_SWAP });
      const quote = await context.service.quote('consumer', request);
      const prepared = await context.service.prepare('consumer', quote.quoteId);
      return { ...context, quote, prepared };
    }

    const programsCalled = (unsignedTxBase64: string) => {
      const { message } = VersionedTransaction.deserialize(
        Buffer.from(unsignedTxBase64, 'base64'),
      );
      return message.compiledInstructions.map((ix) =>
        message.staticAccountKeys[ix.programIdIndex].toBase58(),
      );
    };

    it('swaps without a settings change, on an allowance from the vault', async () => {
      const { prepared, quote } = await preparedSwap();

      // What the device will be shown is the swap that was quoted.
      const described = describeTransaction(prepared.unsignedTxBase64, {
        addresses,
      });
      expect(described).toMatchObject({
        kind: 'swap',
        outputMint: 'SOL',
        amountIn: BigInt(quote.amountInRaw),
        quotedAmountOut: BigInt(quote.amountOutRaw),
        slippageBps: quote.slippageBps,
      });
    });

    it('calls the swap program beside the vault, not from inside it', async () => {
      const { prepared } = await preparedSwap();

      // The policy does not admit the swap program, so the vault cannot be
      // the one calling it.
      expect(programsCalled(prepared.unsignedTxBase64)).toContain(
        JUPITER_PROGRAM_ID.toBase58(),
      );
    });

    it('still asks for both of the Account’s signatures', async () => {
      const { prepared } = await preparedSwap();
      const { message } = VersionedTransaction.deserialize(
        Buffer.from(prepared.unsignedTxBase64, 'base64'),
      );
      const required = message.staticAccountKeys
        .slice(0, message.header.numRequiredSignatures)
        .map(String);

      expect(required).toEqual(
        expect.arrayContaining([
          primary.publicKey.toBase58(),
          approval.publicKey.toBase58(),
        ]),
      );
    });

    it('swaps SOL the same way', async () => {
      const { prepared } = await preparedSwap({
        inputMint: WRAPPED_SOL_MINT.toBase58(),
        outputMint: USDC.toBase58(),
        amountRaw: '1000000000',
      });

      expect(
        describeTransaction(prepared.unsignedTxBase64, { addresses }),
      ).toMatchObject({ kind: 'swap', inputMint: 'SOL' });
    });

    it('refuses an Account whose policy was not written by provisioning', async () => {
      const { service } = setUp({ allowed: [] });

      await expect(service.quote('consumer', usdcToSol)).rejects.toBeInstanceOf(
        AccountNeedsUpdateError,
      );
    });
  });

  it('keeps calling the swap program from the vault where the policy admits it', async () => {
    const { service } = setUp();
    const quote = await service.quote('consumer', usdcToSol);
    const { unsignedTxBase64 } = await service.prepare(
      'consumer',
      quote.quoteId,
    );
    const { message } = VersionedTransaction.deserialize(
      Buffer.from(unsignedTxBase64, 'base64'),
    );
    const called = message.compiledInstructions.map((ix) =>
      message.staticAccountKeys[ix.programIdIndex].toBase58(),
    );

    expect(called).not.toContain(JUPITER_PROGRAM_ID.toBase58());
  });

  describe('submit', () => {
    async function prepared(options: Parameters<typeof setUp>[0] = {}) {
      const context = setUp(options);
      const quote = await context.service.quote('consumer', usdcToSol);
      const { unsignedTxBase64 } = await context.service.prepare(
        'consumer',
        quote.quoteId,
      );
      return { ...context, unsignedTxBase64 };
    }

    it('sells nothing a Jar owns, however long ago it was prepared', async () => {
      const heldByJars: { mint?: string } = {};
      const { service, sent } = setUp({ heldByJars });
      const quote = await service.quote('consumer', usdcToSol);
      const { unsignedTxBase64 } = await service.prepare(
        'consumer',
        quote.quoteId,
      );
      heldByJars.mint = USDC.toBase58();
      await expect(
        service.submit('consumer', sign(unsignedTxBase64, [primary, approval])),
      ).rejects.toThrow('JAR_SHARES');
      expect(sent).toEqual([]);
      await expect(service.quote('consumer', usdcToSol)).rejects.toThrow(
        'JAR_SHARES',
      );
    });

    it('broadcasts a swap both of the Account signers have signed', async () => {
      const { service, sent, recorded, unsignedTxBase64 } = await prepared();
      const signed = sign(unsignedTxBase64, [primary, approval]);
      await expect(service.submit('consumer', signed)).resolves.toEqual({
        signature: 'signature',
      });
      expect(sent).toEqual([signed]);
      expect(recorded).toEqual([
        {
          userId: 'consumer',
          signature: 'signature',
          inputMint: USDC.toBase58(),
          outputMint: WRAPPED_SOL_MINT.toBase58(),
          amountInRaw: '100000000',
          amountOutRaw: '1440000000',
          venues: ['Whirlpool'],
          inputDecimals: 6,
          outputDecimals: 9,
        },
      ]);
      // A second submit of the same bytes finds nothing prepared.
      await expect(service.submit('consumer', signed)).rejects.toBeInstanceOf(
        SwapMismatchError,
      );
    });

    it('labels the swap before it can land', async () => {
      const { service, sent, recorded, steps, unsignedTxBase64 } =
        await prepared({ signsApart: true });
      const signed = sign(unsignedTxBase64, [primary, approval]);
      const sponsored = sign(signed, [feePayer]);
      await service.submit('consumer', signed);

      expect(steps).toEqual(['record', 'send']);
      expect(sent).toEqual([sponsored]);
      const tx = VersionedTransaction.deserialize(
        Buffer.from(sponsored, 'base64'),
      );
      expect(recorded).toEqual([
        expect.objectContaining({
          signature: getBase58Decoder().decode(tx.signatures[0]),
        }),
      ]);
    });

    it('sends nothing when the label cannot be saved', async () => {
      const { service, sent, unsignedTxBase64 } = await prepared({
        signsApart: true,
        recordFails: true,
      });
      const signed = sign(unsignedTxBase64, [primary, approval]);

      await expect(service.submit('consumer', signed)).rejects.toThrow(
        'database down',
      );
      expect(sent).toEqual([]);
    });

    it('refuses a swap one signature short', async () => {
      const { service, sent, unsignedTxBase64 } = await prepared();
      await expect(
        service.submit('consumer', sign(unsignedTxBase64, [primary])),
      ).rejects.toBeInstanceOf(SwapMismatchError);
      expect(sent).toEqual([]);
    });

    it('refuses a swap prepared for another Consumer', async () => {
      const { service, unsignedTxBase64 } = await prepared();
      await expect(
        service.submit(
          'someone-else',
          sign(unsignedTxBase64, [primary, approval]),
        ),
      ).rejects.toBeInstanceOf(SwapMismatchError);
    });

    it('refuses a transaction it did not build', async () => {
      const { service, sent } = await prepared();
      const message = new TransactionMessage({
        payerKey: feePayer.publicKey,
        recentBlockhash: BLOCKHASH,
        instructions: [],
      }).compileToV0Message();
      await expect(
        service.submit(
          'consumer',
          Buffer.from(new VersionedTransaction(message).serialize()).toString(
            'base64',
          ),
        ),
      ).rejects.toBeInstanceOf(SwapMismatchError);
      expect(sent).toEqual([]);
    });
  });
});
