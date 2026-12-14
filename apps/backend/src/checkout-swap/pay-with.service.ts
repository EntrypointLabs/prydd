import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PublicKey } from '@solana/web3.js';
import {
  EARN_PROVIDERS,
  JUPITER_EARN_ASSETS,
  WRAPPED_SOL_MINT,
  deriveAccountAddresses,
  derivePolicyAddress,
} from '@prydd/smart-account';

import {
  CHECKOUT_SWAP_POLICY_SEED,
  mayHoldCheckoutSwapPolicy,
  SQUADS_ACCOUNT_STORE,
  type SquadsAccountStore,
} from '../account/account.interface';
import { checkoutSwapEnabled } from '../account/checkout-swap.config';
import { InsufficientBalanceError } from '../capability/capability.errors';
import { CoinGeckoClient } from '../coingecko/coingecko.client';
import type { OnchainTokenInfo } from '../coingecko/coingecko.client';
import { assessHolding } from '../coingecko/payable-holding';
import { SOLANA_RPC, type SolanaRpc } from '../solana/solana-rpc.interface';
import { SWAP_CHAIN, type SwapChain } from '../swap/swap.interface';
import { PayWithUnavailableError } from './checkout-swap.errors';
import {
  formatTokenAmount,
  formatUsd,
  rankOptions,
  reasonFor,
  type RankedOption,
} from './pay-options';

const USDC_DECIMALS = 6;

/**
 * Token safety and pool data cost one CoinGecko call per mint. A wallet full
 * of airdropped dust would otherwise spend the call budget on tokens nobody
 * means to pay with, so only the most valuable holdings are looked up.
 */
const MAX_INFO_LOOKUPS = 12;

/**
 * Lending receipts are positions, not money a shopper can spend: selling one
 * at checkout would quietly close an Earn position.
 */
const EARN_RECEIPT_MINTS = new Set<string>([
  ...Object.values(EARN_PROVIDERS).map((p) => p.receipt),
  ...Object.values(JUPITER_EARN_ASSETS).map((a) => a.receipt),
]);

export interface PayWithOptions {
  options: RankedOption[];
  /** The Consumer holds other assets but has not turned on paying with them. */
  otherAssetsOff: boolean;
}

export type PayWithDecision =
  | { kind: 'pay'; option: RankedOption }
  | { kind: 'choice'; options: RankedOption[] };

/**
 * What a shopper can pay this order with: Dollars, or any token in Cash or
 * Investments that CoinGecko prices as liquid and safe enough to sell.
 *
 * Native SOL and wrapped SOL are left out for now. The checkout-swap policy
 * pins a Token-program transfer and a Jupiter route out of a vault token
 * account, and paying from lamports would need a wrap the policy does not
 * admit.
 */
@Injectable()
export class PayWithService {
  private readonly logger = new Logger(PayWithService.name);

  constructor(
    private readonly config: ConfigService,
    @Inject(SOLANA_RPC) private readonly solana: SolanaRpc,
    @Inject(SQUADS_ACCOUNT_STORE) private readonly store: SquadsAccountStore,
    @Inject(SWAP_CHAIN) private readonly chain: SwapChain,
    private readonly coingecko: CoinGeckoClient,
  ) {}

  get enabled(): boolean {
    return checkoutSwapEnabled(this.config);
  }

  get usdcMint(): string {
    return this.config.getOrThrow<string>('EXPO_PUBLIC_USDC_MINT_ADDRESS');
  }

  async options(
    consumerId: string,
    usdcSettlementRaw: string,
  ): Promise<PayWithOptions> {
    const account = await this.store.findByUserId(consumerId);
    if (!account) return { options: [], otherAssetsOff: false };
    const addresses = deriveAccountAddresses(account.settingsSeed);
    const usdcMint = this.usdcMint;
    const owed = BigInt(usdcSettlementRaw);

    const [balances, swapPolicy] = await Promise.all([
      this.solana.getTokenBalances(addresses.vault.toBase58()),
      mayHoldCheckoutSwapPolicy(account)
        ? this.swapPolicy(addresses.settings)
        : 'unavailable',
    ]);

    const options: RankedOption[] = [];
    const usdcRaw = balances
      .filter((b) => b.mint === usdcMint)
      .reduce((sum, b) => sum + b.amountRaw, 0n);
    if (usdcRaw > 0n) {
      const verdict = usdcRaw >= owed ? 'payable' : 'not_enough';
      options.push({
        mint: usdcMint,
        label: 'Dollars',
        symbol: 'USDC',
        iconUrl: null,
        verdict,
        reason: reasonFor(verdict),
        amountDisplay:
          verdict === 'payable' ? formatUsd(usd(owed, USDC_DECIMALS)) : null,
        holdingDisplay: formatUsd(usd(usdcRaw, USDC_DECIMALS)),
        holdingUsd: usd(usdcRaw, USDC_DECIMALS),
        decimals: USDC_DECIMALS,
        holdingRaw: usdcRaw,
        ...(verdict === 'payable' ? { amountNeededRaw: owed } : {}),
      });
    }

    const otherAssets = balances.filter(
      (b) =>
        b.amountRaw > 0n &&
        b.mint !== usdcMint &&
        b.mint !== WRAPPED_SOL_MINT.toBase58() &&
        !EARN_RECEIPT_MINTS.has(b.mint),
    );
    if (swapPolicy === 'on') {
      options.push(
        ...(await this.tokenOptions(otherAssets, usd(owed, USDC_DECIMALS))),
      );
    }
    return {
      options: rankOptions(options, usdcMint),
      otherAssetsOff: swapPolicy === 'off' && otherAssets.length > 0,
    };
  }

  /**
   * The one asset to pay with, or the list to choose from.
   *
   * A named asset is honoured only if it can pay: the shopper's pick is a
   * request, and the order's terms are still checked here.
   */
  decide(
    { options, otherAssetsOff }: PayWithOptions,
    payWith: string | undefined,
  ): PayWithDecision {
    const payable = options.filter((o) => o.verdict === 'payable');
    if (payWith) {
      const picked = payable.find((o) => o.mint === payWith);
      if (!picked) {
        throw new PayWithUnavailableError(
          `${payWith} cannot pay this order right now`,
        );
      }
      return { kind: 'pay', option: picked };
    }
    if (payable.length === 0) {
      throw new InsufficientBalanceError(
        'nothing in this Account can pay this order',
        otherAssetsOff,
      );
    }
    if (payable.length === 1) return { kind: 'pay', option: payable[0] };
    return { kind: 'choice', options };
  }

  private async tokenOptions(
    held: { mint: string; amountRaw: bigint; decimals: number }[],
    orderUsd: number,
  ): Promise<RankedOption[]> {
    if (held.length === 0) return [];
    const prices = await this.coingecko.tokenPrices(held.map((h) => h.mint));
    const worth = (h: (typeof held)[number]) =>
      usd(h.amountRaw, h.decimals) * (prices.get(h.mint)?.usdPrice ?? 0);
    const lookedUp = held
      .filter((h) => prices.has(h.mint))
      .sort((a, b) => worth(b) - worth(a))
      .slice(0, MAX_INFO_LOOKUPS);
    const infos = new Map<string, OnchainTokenInfo | null>(
      await Promise.all(
        lookedUp.map(
          async (h) =>
            [h.mint, await this.coingecko.tokenInfo(h.mint)] as const,
        ),
      ),
    );

    const now = Math.floor(Date.now() / 1000);
    return held.map((h) => {
      const info = infos.get(h.mint) ?? null;
      const assessment = assessHolding(
        h,
        orderUsd,
        prices.get(h.mint),
        info,
        now,
      );
      const symbol = info?.symbol?.toUpperCase() || shortMint(h.mint);
      return {
        mint: h.mint,
        label: info?.name || symbol,
        symbol,
        iconUrl: info?.imageUrl ?? null,
        verdict: assessment.verdict,
        reason: reasonFor(assessment.verdict),
        amountDisplay:
          assessment.amountNeededRaw !== undefined
            ? formatTokenAmount(assessment.amountNeededRaw, h.decimals, symbol)
            : null,
        holdingDisplay:
          assessment.holdingUsd === null
            ? null
            : formatUsd(assessment.holdingUsd),
        holdingUsd: assessment.holdingUsd,
        decimals: h.decimals,
        holdingRaw: h.amountRaw,
        amountNeededRaw: assessment.amountNeededRaw,
        usdPrice: prices.get(h.mint)?.usdPrice,
      };
    });
  }

  /**
   * Tokens can pay only through the checkout-swap policy, on mainnet where
   * the venues and prices are, and only on an Account provisioned with it.
   * 'off' is an Account that could have it and does not; 'unavailable' is one
   * nobody can say that about right now.
   */
  private async swapPolicy(
    settings: PublicKey,
  ): Promise<'on' | 'off' | 'unavailable'> {
    if (!this.enabled) return 'unavailable';
    if (this.config.get<string>('SOLANA_CLUSTER') !== 'mainnet') {
      return 'unavailable';
    }
    try {
      const [exists] = await this.chain.exists([
        derivePolicyAddress(settings, CHECKOUT_SWAP_POLICY_SEED),
      ]);
      return exists ? 'on' : 'off';
    } catch (err) {
      this.logger.warn(
        `checkout_swap.policy_read_failed reason=${(err as Error).message}`,
      );
      return 'unavailable';
    }
  }
}

function usd(raw: bigint, decimals: number): number {
  return Number(raw) / 10 ** decimals;
}

function shortMint(mint: string): string {
  return `${mint.slice(0, 4)}…${mint.slice(-4)}`;
}
