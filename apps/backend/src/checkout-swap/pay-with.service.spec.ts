import type { ConfigService } from '@nestjs/config';
import { Keypair } from '@solana/web3.js';
import { EARN_PROVIDERS, WRAPPED_SOL_MINT } from '@prydd/smart-account';

import type { SquadsAccountStore } from '../account/account.interface';
import { InsufficientBalanceError } from '../capability/capability.errors';
import type {
  CoinGeckoClient,
  OnchainTokenInfo,
  OnchainTokenPrice,
} from '../coingecko/coingecko.client';
import type { SolanaRpc, TokenBalance } from '../solana/solana-rpc.interface';
import type { SwapChain } from '../swap/swap.interface';
import { PayWithUnavailableError } from './checkout-swap.errors';
import { PayWithService } from './pay-with.service';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const SCAM = Keypair.generate().publicKey.toBase58();
const DUST = Keypair.generate().publicKey.toBase58();
const NOW = Math.floor(Date.now() / 1000);

function liquid(usdPrice: number): OnchainTokenPrice {
  return {
    usdPrice,
    totalReserveUsd: 50_000_000,
    volume24hUsd: 1_000_000,
    lastTradeAt: NOW - 60,
  };
}

function info(over: Partial<OnchainTokenInfo> = {}): OnchainTokenInfo {
  return {
    symbol: 'bonk',
    name: 'Bonk',
    imageUrl: 'https://img/bonk.png',
    decimals: 5,
    freezable: false,
    mintable: false,
    honeypot: false,
    top10HolderPercent: 20,
    holderCount: 900_000,
    verified: true,
    ...over,
  };
}

function setup(opts: {
  balances: TokenBalance[];
  enabled?: boolean;
  cluster?: string;
  policyExists?: boolean;
  spendingLimitPolicySeed?: bigint;
  prices?: Record<string, OnchainTokenPrice>;
  infos?: Record<string, OnchainTokenInfo | null>;
}) {
  const config = {
    get: (k: string) =>
      k === 'CHECKOUT_SWAP_ENABLED'
        ? (opts.enabled ?? true)
        : k === 'SOLANA_CLUSTER'
          ? (opts.cluster ?? 'mainnet')
          : undefined,
    getOrThrow: (k: string) => {
      if (k === 'EXPO_PUBLIC_USDC_MINT_ADDRESS') return USDC;
      throw new Error(k);
    },
  } as unknown as ConfigService;
  const solana = {
    getTokenBalances: jest.fn().mockResolvedValue(opts.balances),
  } as unknown as SolanaRpc;
  const store = {
    findByUserId: jest.fn().mockResolvedValue({
      settingsSeed: 7n,
      spendingLimitPolicySeed: opts.spendingLimitPolicySeed ?? null,
    }),
  } as unknown as SquadsAccountStore;
  const chain = {
    exists: jest.fn().mockResolvedValue([opts.policyExists ?? true]),
  } as unknown as SwapChain;
  const coingecko = {
    tokenPrices: jest.fn((mints: string[]) => {
      const map = new Map<string, OnchainTokenPrice>();
      for (const m of mints) {
        const p = opts.prices?.[m];
        if (p) map.set(m, p);
      }
      return Promise.resolve(map);
    }),
    tokenInfo: jest.fn((mint: string) =>
      Promise.resolve(opts.infos?.[mint] ?? null),
    ),
  };
  const service = new PayWithService(
    config,
    solana,
    store,
    chain,
    coingecko as unknown as CoinGeckoClient,
  );
  return { service, coingecko, chain };
}

const usdc = (raw: bigint): TokenBalance => ({
  mint: USDC,
  amountRaw: raw,
  decimals: 6,
});

describe('PayWithService.options', () => {
  it('lists Dollars and payable tokens with consumer wording', async () => {
    const { service } = setup({
      balances: [
        usdc(50_000_000n),
        { mint: BONK, amountRaw: 2_000_000_000_00000n, decimals: 5 },
      ],
      prices: { [BONK]: liquid(0.00002) },
      infos: { [BONK]: info() },
    });
    const options = await service.options('c1', '12000000');

    expect(options.map((o) => o.mint)).toEqual([USDC, BONK]);
    expect(options[0]).toMatchObject({
      label: 'Dollars',
      verdict: 'payable',
      amountDisplay: '$12.00',
      holdingDisplay: '$50.00',
      reason: null,
    });
    expect(options[1]).toMatchObject({
      label: 'Bonk',
      iconUrl: 'https://img/bonk.png',
      verdict: 'payable',
      amountDisplay: '618K BONK',
      holdingDisplay: '$40,000.00',
    });
  });

  it('greys tokens with a plain reason and leaves out SOL, Earn receipts and zero balances', async () => {
    const { service } = setup({
      balances: [
        usdc(1_000_000n),
        { mint: SCAM, amountRaw: 10n ** 12n, decimals: 6 },
        { mint: DUST, amountRaw: 5n, decimals: 6 },
        {
          mint: WRAPPED_SOL_MINT.toBase58(),
          amountRaw: 10n ** 10n,
          decimals: 9,
        },
        {
          mint: EARN_PROVIDERS.kamino.receipt,
          amountRaw: 10n ** 9n,
          decimals: 6,
        },
        { mint: BONK, amountRaw: 0n, decimals: 5 },
      ],
      prices: { [SCAM]: liquid(1) },
      infos: { [SCAM]: info({ symbol: 'scam', name: 'Scam', honeypot: true }) },
    });
    const options = await service.options('c1', '12000000');

    expect(options.map((o) => [o.mint, o.verdict, o.reason])).toEqual([
      [USDC, 'not_enough', 'Not enough to cover this'],
      [SCAM, 'unsafe', "Can't be used for payments"],
      [DUST, 'unpriced', 'No price available'],
    ]);
    expect(
      options.every((o) => o.verdict === 'payable' || o.amountDisplay === null),
    ).toBe(true);
  });

  it('offers only Dollars when the Account has no checkout-swap policy', async () => {
    const { service, coingecko } = setup({
      balances: [
        usdc(50_000_000n),
        { mint: BONK, amountRaw: 10n ** 15n, decimals: 5 },
      ],
      policyExists: false,
      prices: { [BONK]: liquid(0.00002) },
    });
    const options = await service.options('c1', '12000000');
    expect(options.map((o) => o.mint)).toEqual([USDC]);
    expect(coingecko.tokenPrices).not.toHaveBeenCalled();
  });

  it('never takes a Spending Limit at the same seed for the checkout-swap policy', async () => {
    const { service } = setup({
      balances: [
        usdc(50_000_000n),
        { mint: BONK, amountRaw: 10n ** 15n, decimals: 5 },
      ],
      spendingLimitPolicySeed: 3n,
      prices: { [BONK]: liquid(0.00002) },
    });
    const options = await service.options('c1', '12000000');
    expect(options.map((o) => o.mint)).toEqual([USDC]);
  });

  it('offers only Dollars off mainnet or with the feature off', async () => {
    for (const over of [{ cluster: 'devnet' }, { enabled: false }]) {
      const { service } = setup({
        balances: [
          usdc(50_000_000n),
          { mint: BONK, amountRaw: 10n ** 15n, decimals: 5 },
        ],
        prices: { [BONK]: liquid(0.00002) },
        ...over,
      });
      const options = await service.options('c1', '12000000');
      expect(options.map((o) => o.mint)).toEqual([USDC]);
    }
  });
});

describe('PayWithService.decide', () => {
  async function optionsFor(balances: TokenBalance[]) {
    const { service } = setup({
      balances,
      prices: { [BONK]: liquid(0.00002) },
      infos: { [BONK]: info() },
    });
    return { service, options: await service.options('c1', '12000000') };
  }
  const bonk = { mint: BONK, amountRaw: 10n ** 15n, decimals: 5 };

  it('pays from the only payable asset without asking', async () => {
    const { service, options } = await optionsFor([usdc(1n), bonk]);
    expect(service.decide(options, undefined)).toMatchObject({
      kind: 'pay',
      option: { mint: BONK },
    });
  });

  it('asks when more than one asset can pay', async () => {
    const { service, options } = await optionsFor([usdc(50_000_000n), bonk]);
    const decision = service.decide(options, undefined);
    expect(decision.kind).toBe('choice');
  });

  it('honours a payable pick and refuses one that cannot pay', async () => {
    const { service, options } = await optionsFor([usdc(1n), bonk]);
    expect(service.decide(options, BONK)).toMatchObject({ kind: 'pay' });
    expect(() => service.decide(options, USDC)).toThrow(
      PayWithUnavailableError,
    );
  });

  it('is INSUFFICIENT_BALANCE when nothing can pay', async () => {
    const { service, options } = await optionsFor([usdc(1n)]);
    expect(() => service.decide(options, undefined)).toThrow(
      InsufficientBalanceError,
    );
  });
});
