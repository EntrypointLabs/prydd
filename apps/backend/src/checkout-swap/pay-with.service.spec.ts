import type { ConfigService } from '@nestjs/config';
import { Keypair } from '@solana/web3.js';
import {
  deriveAccountAddresses,
  derivePolicyAddress,
  EARN_PROVIDERS,
  WRAPPED_SOL_MINT,
} from '@prydd/smart-account';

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
  checkoutSwapPolicySeed?: bigint;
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
      checkoutSwapPolicySeed: opts.checkoutSwapPolicySeed ?? null,
    }),
  } as unknown as SquadsAccountStore;
  const exists = jest.fn().mockResolvedValue([opts.policyExists ?? true]);
  const chain = { exists } as unknown as SwapChain;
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
  return { service, coingecko, chain, exists };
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
    const { options } = await service.options('c1', '12000000');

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
    const { options } = await service.options('c1', '12000000');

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
    const { options } = await service.options('c1', '12000000');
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
    const { options } = await service.options('c1', '12000000');
    expect(options.map((o) => o.mint)).toEqual([USDC]);
  });

  it('finds the policy where turning it on later put it', async () => {
    const { service, exists } = setup({
      balances: [
        usdc(50_000_000n),
        { mint: BONK, amountRaw: 10n ** 15n, decimals: 5 },
      ],
      spendingLimitPolicySeed: 3n,
      checkoutSwapPolicySeed: 4n,
      prices: { [BONK]: liquid(0.00002) },
    });
    const { options } = await service.options('c1', '12000000');
    expect(options.map((o) => o.mint)).toContain(BONK);
    expect(exists).toHaveBeenCalledWith([
      derivePolicyAddress(deriveAccountAddresses(7n).settings, 4n),
    ]);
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
      const { options } = await service.options('c1', '12000000');
      expect(options.map((o) => o.mint)).toEqual([USDC]);
    }
  });

  it.each([
    ['other assets and no policy', { policyExists: false }, true],
    ['the policy already', {}, false],
    ['the feature off', { policyExists: false, enabled: false }, false],
    ['another cluster', { policyExists: false, cluster: 'devnet' }, false],
    [
      'a Spending Limit where the policy would go',
      { policyExists: false, spendingLimitPolicySeed: 3n },
      true,
    ],
    [
      'nothing but Dollars, SOL and Earn',
      {
        policyExists: false,
        balances: [
          usdc(50_000_000n),
          {
            mint: WRAPPED_SOL_MINT.toBase58(),
            amountRaw: 10n ** 9n,
            decimals: 9,
          },
          {
            mint: Object.values(EARN_PROVIDERS)[0].receipt,
            amountRaw: 10n ** 6n,
            decimals: 6,
          },
          { mint: BONK, amountRaw: 0n, decimals: 5 },
        ],
      },
      false,
    ],
  ])('with %s, otherAssetsOff is right', async (_name, over, expected) => {
    const { service } = setup({
      balances: [
        usdc(50_000_000n),
        { mint: BONK, amountRaw: 10n ** 15n, decimals: 5 },
      ],
      ...over,
    });
    const { otherAssetsOff } = await service.options('c1', '12000000');
    expect(otherAssetsOff).toBe(expected);
  });

  it('does not claim other assets are off when the policy cannot be read', async () => {
    const { service, chain } = setup({
      balances: [{ mint: BONK, amountRaw: 10n ** 15n, decimals: 5 }],
    });
    (chain.exists as jest.Mock).mockRejectedValue(new Error('rpc down'));
    const { otherAssetsOff } = await service.options('c1', '12000000');
    expect(otherAssetsOff).toBe(false);
  });
});

describe('PayWithService.decide', () => {
  async function optionsFor(balances: TokenBalance[]) {
    const { service } = setup({
      balances,
      prices: { [BONK]: liquid(0.00002) },
      infos: { [BONK]: info() },
    });
    return { service, payable: await service.options('c1', '12000000') };
  }
  const bonk = { mint: BONK, amountRaw: 10n ** 15n, decimals: 5 };

  it('shows the $8 picker with ZEC eligible and Dollars short', async () => {
    const zec = Keypair.generate().publicKey.toBase58();
    const { service } = setup({
      balances: [
        usdc(3_000_167n),
        { mint: zec, amountRaw: 1_467_000n, decimals: 8 },
      ],
      prices: { [zec]: liquid(610) },
      infos: { [zec]: { ...info(), symbol: 'ZEC' } },
    });
    const result = await service.options('c1', '8000000');
    expect(service.decide(result, undefined)).toMatchObject({
      kind: 'choice',
      options: [
        { mint: zec, verdict: 'payable' },
        { mint: USDC, verdict: 'not_enough' },
      ],
    });
    expect(service.decide(result, zec)).toMatchObject({
      kind: 'pay',
      option: { mint: zec },
    });
  });

  it('preserves the direct path for a single holding', async () => {
    const { service, payable } = await optionsFor([usdc(15_000_000n)]);
    expect(service.decide(payable, undefined)).toMatchObject({
      kind: 'pay',
      option: { mint: USDC },
    });
  });

  it('asks when more than one asset can pay', async () => {
    const { service, payable } = await optionsFor([usdc(50_000_000n), bonk]);
    const decision = service.decide(payable, undefined);
    expect(decision.kind).toBe('choice');
  });

  it('honours a payable pick and refuses one that cannot pay', async () => {
    const { service, payable } = await optionsFor([usdc(1n), bonk]);
    expect(service.decide(payable, BONK)).toMatchObject({ kind: 'pay' });
    expect(() => service.decide(payable, USDC)).toThrow(
      PayWithUnavailableError,
    );
  });

  it('is INSUFFICIENT_BALANCE when nothing can pay', async () => {
    const { service, payable } = await optionsFor([usdc(1n)]);
    expect(() => service.decide(payable, undefined)).toThrow(
      InsufficientBalanceError,
    );
  });

  it('says on the refusal that other assets are held but not turned on', () => {
    const { service } = setup({ balances: [] });
    for (const otherAssetsOff of [true, false]) {
      let refusal: unknown;
      try {
        service.decide({ options: [], otherAssetsOff }, undefined);
      } catch (err) {
        refusal = err;
      }
      expect(refusal).toBeInstanceOf(InsufficientBalanceError);
      expect(refusal).toMatchObject({ otherAssetsOff });
    }
  });
});
