/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import type { ConfigService } from '@nestjs/config';
import { getBase58Decoder } from '@solana/kit';
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  TransactionInstruction,
} from '@solana/web3.js';
import { ASSOCIATED_TOKEN_PROGRAM_ID } from '@solana/spl-token';
import * as smartAccount from '@prydd/smart-account';

import type { SquadsAccountStore } from '../account/account.interface';
import type { CheckoutGuardSigner } from '../settlement/checkout-guard.signer';
import { NoSwapRouteError, SwapPriceMovedError } from '../swap/swap.errors';
import type { SwapChain, SwapProvider } from '../swap/swap.interface';
import { CheckoutSwapUnavailableError } from './checkout-swap.errors';
import { CheckoutSwapService } from './checkout-swap.service';
import type { RankedOption } from './pay-options';

jest.mock('@prydd/smart-account', () => {
  const actual = jest.requireActual('@prydd/smart-account');
  return { ...actual, buildCheckoutSwap: jest.fn() };
});
const buildCheckoutSwap = smartAccount.buildCheckoutSwap as jest.Mock;

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const owner = Keypair.generate();
const feePayer = Keypair.generate().publicKey;
const guard = Keypair.generate().publicKey;
const primary = Keypair.generate().publicKey;

const POLICY_CALL = new TransactionInstruction({
  programId: smartAccount.PROGRAM_ID,
  keys: [{ pubkey: primary, isSigner: true, isWritable: false }],
  data: Buffer.from([1]),
});

const NAMES_PAYMENT = expect.objectContaining({
  programId: ComputeBudgetProgram.programId,
});

function bonk(over: Partial<RankedOption> = {}): RankedOption {
  return {
    mint: BONK,
    label: 'Bonk',
    symbol: 'BONK',
    iconUrl: null,
    verdict: 'payable',
    reason: null,
    amountDisplay: '618K BONK',
    holdingDisplay: '$40.00',
    holdingUsd: 40,
    decimals: 5,
    holdingRaw: 200_000_000_000n,
    amountNeededRaw: 61_800_000_000n,
    usdPrice: 0.00002,
    ...over,
  };
}

function price(
  amountInRaw: string,
  amountOutRaw: string,
  venues = ['Raydium'],
) {
  return {
    inputMint: BONK,
    outputMint: USDC,
    amountInRaw,
    amountOutRaw,
    slippageBps: 100,
    venue: venues[0],
    venues,
    providerQuote: {},
  };
}

function setup(opts: { exists?: boolean[]; ownTable?: string } = {}) {
  const config = {
    get: (k: string) =>
      k === 'CHECKOUT_LOOKUP_TABLE_ADDRESS' ? opts.ownTable : undefined,
    getOrThrow: (k: string) => {
      if (k === 'EXPO_PUBLIC_USDC_MINT_ADDRESS') return USDC;
      if (k === 'CHECKOUT_SETTLEMENT_OWNER_SECRET_KEY') {
        return getBase58Decoder().decode(owner.secretKey);
      }
      throw new Error(k);
    },
  } as unknown as ConfigService;
  const store = {
    findByUserId: jest.fn().mockResolvedValue({
      settingsSeed: 7n,
      primarySigner: primary.toBase58(),
    }),
  } as unknown as SquadsAccountStore;
  const provider = {
    name: 'jupiter',
    quote: jest.fn(),
    route: jest.fn().mockResolvedValue({
      instruction: new TransactionInstruction({
        programId: smartAccount.JUPITER_PROGRAM_ID,
        keys: [],
        data: Buffer.alloc(0),
      }),
      lookupTables: ['Alt1111'],
    }),
  };
  const chain = {
    feePayer: feePayer.toBase58(),
    exists: jest.fn().mockResolvedValue(opts.exists ?? [true, true]),
    lookupTables: jest.fn().mockResolvedValue([]),
    draft: jest.fn().mockReturnValue('DRAFT'),
    compile: jest.fn().mockResolvedValue({
      unsignedTxBase64: 'UNSIGNED',
      messageBase64: 'MESSAGE',
      blockhash: 'Hash',
      lastValidBlockHeight: 10,
    }),
  };
  const guardSigner = { address: guard.toBase58() } as CheckoutGuardSigner;
  const service = new CheckoutSwapService(
    config,
    store,
    provider as unknown as SwapProvider,
    chain as unknown as SwapChain,
    guardSigner,
  );
  return { service, provider, chain };
}

beforeEach(() => {
  buildCheckoutSwap.mockReset().mockReturnValue(POLICY_CALL);
});

describe('CheckoutSwapService.build', () => {
  it('makes like Payments different transactions without tightening any limit', async () => {
    const tagFor = async (reference: string) => {
      const { service, provider, chain } = setup();
      provider.quote.mockResolvedValue(price('61800000000', '12400000'));
      await service.build({
        reference,
        consumerId: 'same',
        usdcSettlementRaw: '12000000',
        option: bonk(),
      });
      const [tag] = chain.compile.mock.calls[0][0]
        .instructions as TransactionInstruction[];
      return tag.data;
    };
    const first = await tagFor('pi_1');
    expect(await tagFor('pi_1')).toEqual(first);
    expect(await tagFor('pi_2')).not.toEqual(first);
    // Solana treats anything above the 64 MiB maximum as the maximum.
    expect(first.readUInt8(0)).toBe(4);
    expect(first.readUInt32LE(1)).toBeGreaterThanOrEqual(64 * 1024 * 1024);
  });

  it('builds one policy call that pays the exact order, signed by passkey and guard', async () => {
    const { service, provider, chain } = setup();
    provider.quote.mockResolvedValue(price('61800000000', '12400000'));

    const built = await service.build({
      reference: 'pi_1',
      consumerId: 'c1',
      usdcSettlementRaw: '12000000',
      option: bonk(),
    });

    expect(built).toEqual({
      unsignedTxBase64: 'UNSIGNED',
      messageBase64: 'MESSAGE',
      blockhash: 'Hash',
      signerAddress: primary.toBase58(),
      payWith: {
        mint: BONK,
        label: 'Bonk',
        amountRaw: '61800000000',
        decimals: 5,
      },
    });
    const args = buildCheckoutSwap.mock.calls[0][0];
    expect(args.amount).toBe(12_000_000n);
    expect(args.signers.map((k: PublicKey) => k.toBase58())).toEqual([
      primary.toBase58(),
      guard.toBase58(),
    ]);
    expect(args.settlementAccount.toBase58()).toBe(
      smartAccount
        .associatedTokenAddress(
          owner.publicKey,
          new PublicKey(USDC),
          smartAccount.TOKEN_PROGRAM_ID,
        )
        .toBase58(),
    );
    expect(chain.compile).toHaveBeenCalledWith({
      instructions: [NAMES_PAYMENT, POLICY_CALL],
      lookupTables: [],
    });
  });

  it('sizes the input up until the guaranteed output covers the order', async () => {
    const { service, provider } = setup();
    provider.quote
      .mockResolvedValueOnce(price('61800000000', '11000000'))
      .mockImplementation(({ amountInRaw }: { amountInRaw: string }) =>
        Promise.resolve(price(amountInRaw, '13000000')),
      );

    const built = await service.build({
      reference: 'pi_1',
      consumerId: 'c1',
      usdcSettlementRaw: '12000000',
      option: bonk(),
    });

    const second = provider.quote.mock.calls[1][0].amountInRaw as string;
    expect(BigInt(second)).toBeGreaterThan(61_800_000_000n);
    expect(built.payWith.amountRaw).toBe(second);
  });

  it('never sizes past the amount the shopper confirmed', async () => {
    const { service, provider } = setup();
    provider.quote.mockImplementation(
      ({ amountInRaw }: { amountInRaw: string }) =>
        Promise.resolve(price(amountInRaw, '11000000')),
    );
    await expect(
      service.build({
        reference: 'pi_1',
        consumerId: 'c1',
        usdcSettlementRaw: '12000000',
        option: bonk(),
        maxAmountInRaw: 63_000_000_000n,
      }),
    ).rejects.toThrow(CheckoutSwapUnavailableError);
    const asked = provider.quote.mock.calls.map((c) =>
      BigInt(c[0].amountInRaw as string),
    );
    expect(asked.every((a) => a <= 63_000_000_000n)).toBe(true);
    expect(asked).toContain(63_000_000_000n);
    expect(buildCheckoutSwap).not.toHaveBeenCalled();
  });

  it('refuses once the whole holding still falls short', async () => {
    const { service, provider } = setup();
    provider.quote.mockImplementation(
      ({ amountInRaw }: { amountInRaw: string }) =>
        Promise.resolve(price(amountInRaw, '5000000')),
    );
    await expect(
      service.build({
        reference: 'pi_1',
        consumerId: 'c1',
        usdcSettlementRaw: '12000000',
        option: bonk(),
      }),
    ).rejects.toThrow(CheckoutSwapUnavailableError);
    expect(buildCheckoutSwap).not.toHaveBeenCalled();
  });

  it('routes around a venue the vault route check refuses', async () => {
    const { service, provider } = setup();
    provider.quote
      .mockResolvedValueOnce(price('61800000000', '12400000', ['Shady']))
      .mockResolvedValue(price('61800000000', '12400000', ['Orca']));
    buildCheckoutSwap
      .mockImplementationOnce(() => {
        throw new Error(smartAccount.ROUTE_TERMS_UNREADABLE);
      })
      .mockReturnValue(POLICY_CALL);

    await service.build({
      reference: 'pi_1',
      consumerId: 'c1',
      usdcSettlementRaw: '12000000',
      option: bonk(),
    });
    expect(provider.quote.mock.calls[1][0].excludeVenues).toEqual(['Shady']);
  });

  it('does not carry multi-venue suspicions into the single-venue search', async () => {
    const { service, provider } = setup();
    provider.quote
      .mockResolvedValueOnce(
        price('61800000000', '12400000', ['Orca', 'Unread']),
      )
      .mockRejectedValueOnce(new NoSwapRouteError('No route'))
      .mockResolvedValue(price('61800000000', '12400000', ['Orca']));
    buildCheckoutSwap
      .mockImplementationOnce(() => {
        throw new Error(smartAccount.ROUTE_TERMS_UNREADABLE);
      })
      .mockReturnValue(POLICY_CALL);

    await service.build({
      reference: 'pi_1',
      consumerId: 'c1',
      usdcSettlementRaw: '12000000',
      option: bonk(),
    });
    expect(provider.quote.mock.calls[1][0].excludeVenues).toEqual([
      'Orca',
      'Unread',
    ]);
    expect(provider.quote.mock.calls[2][0]).toMatchObject({
      directOnly: true,
      excludeVenues: [],
    });
  });

  it('names the exact venue to avoid once a single-venue route is refused', async () => {
    const { service, provider } = setup();
    provider.quote
      .mockRejectedValueOnce(new NoSwapRouteError('No route'))
      .mockResolvedValueOnce(price('61800000000', '12400000', ['Unread']))
      .mockResolvedValue(price('61800000000', '12400000', ['Orca']));
    buildCheckoutSwap
      .mockImplementationOnce(() => {
        throw new Error(smartAccount.ROUTE_TERMS_UNREADABLE);
      })
      .mockReturnValue(POLICY_CALL);

    await service.build({
      reference: 'pi_1',
      consumerId: 'c1',
      usdcSettlementRaw: '12000000',
      option: bonk(),
    });
    expect(provider.quote.mock.calls[2][0]).toMatchObject({
      directOnly: true,
      excludeVenues: ['Unread'],
    });
  });

  it('asks again after the price moved under simulation', async () => {
    const { service, provider, chain } = setup();
    provider.quote.mockResolvedValue(price('61800000000', '12400000'));
    chain.compile.mockRejectedValueOnce(new SwapPriceMovedError('moved'));
    await service.build({
      reference: 'pi_1',
      consumerId: 'c1',
      usdcSettlementRaw: '12000000',
      option: bonk(),
    });
    expect(provider.quote).toHaveBeenCalledTimes(2);
  });

  it('falls back to a single venue when the route is too large to send, without simulating it', async () => {
    const { service, provider, chain } = setup();
    provider.quote.mockResolvedValue(price('61800000000', '12400000'));
    chain.draft.mockImplementationOnce(() => {
      throw new NoSwapRouteError('The route is too large to send');
    });

    await service.build({
      reference: 'pi_1',
      consumerId: 'c1',
      usdcSettlementRaw: '12000000',
      option: bonk(),
    });
    expect(provider.quote.mock.calls[1][0].directOnly).toBe(true);
    expect(chain.compile).toHaveBeenCalledTimes(1);
  });

  it('gives up when even the single-venue route is too large to send', async () => {
    const { service, provider, chain } = setup();
    provider.quote.mockResolvedValue(price('61800000000', '12400000'));
    chain.draft.mockImplementation(() => {
      throw new NoSwapRouteError('The route is too large to send');
    });

    await expect(
      service.build({
        reference: 'pi_1',
        consumerId: 'c1',
        usdcSettlementRaw: '12000000',
        option: bonk(),
      }),
    ).rejects.toThrow('The route is too large to send');
    expect(provider.quote).toHaveBeenCalledTimes(2);
    expect(chain.compile).not.toHaveBeenCalled();
  });

  it('gives up when no route exists even single-venue', async () => {
    const { service, provider } = setup();
    provider.quote.mockRejectedValue(new NoSwapRouteError('No route'));
    await expect(
      service.build({
        reference: 'pi_1',
        consumerId: 'c1',
        usdcSettlementRaw: '12000000',
        option: bonk(),
      }),
    ).rejects.toThrow(CheckoutSwapUnavailableError);
    expect(provider.quote).toHaveBeenCalledTimes(2);
    expect(provider.quote.mock.calls[1][0].directOnly).toBe(true);
  });

  it('opens the vault and pool USDC accounts at the fee payer when missing', async () => {
    const { service, provider, chain } = setup({ exists: [false, false] });
    provider.quote.mockResolvedValue(price('61800000000', '12400000'));
    await service.build({
      reference: 'pi_1',
      consumerId: 'c1',
      usdcSettlementRaw: '12000000',
      option: bonk(),
    });
    const { instructions } = chain.compile.mock.calls[0][0] as {
      instructions: TransactionInstruction[];
    };
    expect(instructions).toHaveLength(4);
    for (const open of instructions.slice(1, 3)) {
      expect(open.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
      expect(open.keys[0].pubkey.equals(feePayer)).toBe(true);
    }
    expect(instructions[3]).toBe(POLICY_CALL);
  });

  it('refuses a policy call that names the fee payer', async () => {
    const { service, provider, chain } = setup();
    provider.quote.mockResolvedValue(price('61800000000', '12400000'));
    buildCheckoutSwap.mockReturnValue(
      new TransactionInstruction({
        programId: smartAccount.PROGRAM_ID,
        keys: [{ pubkey: feePayer, isSigner: false, isWritable: true }],
        data: Buffer.from([1]),
      }),
    );
    await expect(
      service.build({
        reference: 'pi_1',
        consumerId: 'c1',
        usdcSettlementRaw: '12000000',
        option: bonk(),
      }),
    ).rejects.toThrow(CheckoutSwapUnavailableError);
    expect(chain.compile).not.toHaveBeenCalled();
  });

  describe("with Prydd's own lookup table", () => {
    const OWN = Keypair.generate().publicKey;
    const ROUTE_TABLE = Keypair.generate().publicKey;
    const table = (key: PublicKey) =>
      new AddressLookupTableAccount({
        key,
        state: {
          deactivationSlot: BigInt('18446744073709551615'),
          lastExtendedSlot: 0,
          lastExtendedSlotStartIndex: 0,
          addresses: [],
        },
      });

    function withTables() {
      const ctx = setup({ ownTable: OWN.toBase58() });
      ctx.provider.quote.mockResolvedValue(price('61800000000', '12400000'));
      ctx.chain.lookupTables.mockImplementation((addresses: string[]) =>
        Promise.resolve(
          addresses.map((a) => table(a === OWN.toBase58() ? OWN : ROUTE_TABLE)),
        ),
      );
      return ctx;
    }
    const build = (service: CheckoutSwapService) =>
      service.build({
        reference: 'pi_1',
        consumerId: 'c1',
        usdcSettlementRaw: '12000000',
        option: bonk(),
      });
    const compiledTables = (chain: ReturnType<typeof setup>['chain']) =>
      (
        chain.compile.mock.calls[0][0] as {
          lookupTables: AddressLookupTableAccount[];
        }
      ).lookupTables.map((t) => t.key.toBase58());

    it('compiles with it alongside the route tables', async () => {
      const { service, chain } = withTables();
      await build(service);
      expect(chain.lookupTables).toHaveBeenCalledWith([OWN.toBase58()]);
      expect(compiledTables(chain)).toEqual([
        ROUTE_TABLE.toBase58(),
        OWN.toBase58(),
      ]);
    });

    it('still falls back when the route is too large with it', async () => {
      const { service, chain, provider } = withTables();
      chain.draft.mockImplementation(() => {
        throw new NoSwapRouteError('The route is too large to send');
      });
      await expect(build(service)).rejects.toThrow(
        CheckoutSwapUnavailableError,
      );
      expect(provider.quote).toHaveBeenCalledWith(
        expect.objectContaining({ directOnly: true }),
      );
      expect(chain.compile).not.toHaveBeenCalled();
    });

    it('builds without it when it cannot be read', async () => {
      const { service, chain } = withTables();
      chain.lookupTables.mockImplementation((addresses: string[]) =>
        addresses.includes(OWN.toBase58())
          ? Promise.reject(new NoSwapRouteError('Lookup table gone'))
          : Promise.resolve(addresses.map(() => table(ROUTE_TABLE))),
      );
      await build(service);
      expect(compiledTables(chain)).toEqual([ROUTE_TABLE.toBase58()]);
      expect(chain.draft).toHaveBeenCalledTimes(1);
    });
  });
});
