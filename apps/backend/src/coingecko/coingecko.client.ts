import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const PRO_BASE = 'https://pro-api.coingecko.com/api/v3';
const DEMO_BASE = 'https://api.coingecko.com/api/v3';
const NETWORK = 'solana';
const REQUEST_TIMEOUT_MS = 5_000;

/** CoinGecko caps the onchain simple-price endpoint at 100 addresses a call. */
const MAX_PRICE_ADDRESSES = 100;

/**
 * Prices move, token security and pool depth barely do. Separate lifetimes
 * keep a busy checkout from spending its call budget re-reading facts that
 * cannot have changed since the last shopper.
 */
const PRICE_TTL_MS = 30_000;
const INFO_TTL_MS = 10 * 60_000;
const POOLS_TTL_MS = 2 * 60_000;
const FIAT_TTL_MS = 60_000;

export interface OnchainTokenPrice {
  usdPrice: number;
  /** Liquidity across every pool the token trades in. Null when unreported. */
  totalReserveUsd: number | null;
  volume24hUsd: number | null;
  /** Seconds since epoch, or null when the token has never traded. */
  lastTradeAt: number | null;
}

export interface OnchainTokenInfo {
  symbol: string;
  name: string;
  imageUrl: string | null;
  decimals: number | null;
  /** True when someone still holds the power to freeze balances. */
  freezable: boolean;
  /** True when someone can still print more of it. */
  mintable: boolean;
  /** CoinGecko reports this as a boolean or "unknown"; unknown maps to null. */
  honeypot: boolean | null;
  /** Share of supply in the ten largest holders, 0 to 100. */
  top10HolderPercent: number | null;
  holderCount: number | null;
  verified: boolean;
}

export interface OnchainPool {
  address: string;
  reserveUsd: number | null;
  createdAt: string | null;
  buys24h: number;
  sells24h: number;
}

/**
 * Reads CoinGecko's market data for Solana tokens and fiat rates.
 *
 * Every read degrades to "unknown" rather than throwing for a single token:
 * a holding CoinGecko cannot describe is shown as one that cannot pay, never
 * as a failed checkout.
 */
@Injectable()
export class CoinGeckoClient {
  private readonly logger = new Logger(CoinGeckoClient.name);
  private readonly base: string;
  private readonly headers: Record<string, string>;
  private readonly cache = new Map<string, { value: unknown; at: number }>();

  constructor(config: ConfigService) {
    const key = config.get<string>('COINGECKO_API_KEY') ?? '';
    const plan = config.get<string>('COINGECKO_API_PLAN') ?? 'pro';
    this.base = plan === 'demo' ? DEMO_BASE : PRO_BASE;
    this.headers = { accept: 'application/json' };
    if (key) {
      this.headers[plan === 'demo' ? 'x-cg-demo-api-key' : 'x-cg-pro-api-key'] =
        key;
    }
  }

  async tokenPrices(mints: string[]): Promise<Map<string, OnchainTokenPrice>> {
    const prices = new Map<string, OnchainTokenPrice>();
    const stale: string[] = [];
    for (const mint of new Set(mints)) {
      const hit = this.cached<OnchainTokenPrice>(`price:${mint}`, PRICE_TTL_MS);
      if (hit) prices.set(mint, hit);
      else stale.push(mint);
    }

    for (let i = 0; i < stale.length; i += MAX_PRICE_ADDRESSES) {
      const batch = stale.slice(i, i + MAX_PRICE_ADDRESSES);
      const body = await this.get<SimpleTokenPriceBody>(
        `/onchain/simple/networks/${NETWORK}/token_price/${batch.join(',')}` +
          // CoinGecko omits last_trade_timestamp without this flag.
          // assessHolding still rejects missing or stale trades.
          '?include_total_reserve_in_usd=true&include_24hr_vol=true&include_inactive_source=true',
      );
      const attrs = body?.data?.attributes;
      if (!attrs) continue;
      for (const mint of batch) {
        const usdPrice = toNumber(attrs.token_prices?.[mint]);
        if (usdPrice === null || usdPrice <= 0) continue;
        const price: OnchainTokenPrice = {
          usdPrice,
          totalReserveUsd: toNumber(attrs.total_reserve_in_usd?.[mint]),
          volume24hUsd: toNumber(attrs.h24_volume_usd?.[mint]),
          lastTradeAt: toNumber(attrs.last_trade_timestamp?.[mint]),
        };
        prices.set(mint, price);
        this.store(`price:${mint}`, price);
      }
    }
    return prices;
  }

  async tokenInfo(mint: string): Promise<OnchainTokenInfo | null> {
    const hit = this.cached<OnchainTokenInfo>(`info:${mint}`, INFO_TTL_MS);
    if (hit) return hit;

    const body = await this.get<TokenInfoBody>(
      `/onchain/networks/${NETWORK}/tokens/${mint}/info`,
    );
    const a = body?.data?.attributes;
    if (!a) return null;

    const info: OnchainTokenInfo = {
      symbol: a.symbol ?? '',
      name: a.name ?? '',
      imageUrl:
        a.image_url && a.image_url !== 'missing.png' ? a.image_url : null,
      decimals: typeof a.decimals === 'number' ? a.decimals : null,
      freezable: holdsAuthority(a.freeze_authority),
      mintable: holdsAuthority(a.mint_authority),
      honeypot: typeof a.is_honeypot === 'boolean' ? a.is_honeypot : null,
      top10HolderPercent: toNumber(a.holders?.distribution_percentage?.top_10),
      holderCount:
        typeof a.holders?.count === 'number' ? a.holders.count : null,
      verified: a.gt_verified === true,
    };
    this.store(`info:${mint}`, info);
    return info;
  }

  async topPools(mint: string): Promise<OnchainPool[]> {
    const hit = this.cached<OnchainPool[]>(`pools:${mint}`, POOLS_TTL_MS);
    if (hit) return hit;

    const body = await this.get<PoolsBody>(
      `/onchain/networks/${NETWORK}/tokens/${mint}/pools`,
    );
    const pools: OnchainPool[] = (body?.data ?? []).map((p) => ({
      address: p.attributes?.address ?? '',
      reserveUsd: toNumber(p.attributes?.reserve_in_usd),
      createdAt: p.attributes?.pool_created_at ?? null,
      buys24h: p.attributes?.transactions?.h24?.buys ?? 0,
      sells24h: p.attributes?.transactions?.h24?.sells ?? 0,
    }));
    this.store(`pools:${mint}`, pools);
    return pools;
  }

  /**
   * How many units of each fiat currency one US dollar buys, read off USDC's
   * price so the rate matches the asset a Merchant is actually paid in.
   */
  async usdFiatRates(currencies: string[]): Promise<Map<string, number>> {
    const codes = [...new Set(currencies.map((c) => c.toLowerCase()))];
    const key = `fiat:${codes.sort().join(',')}`;
    const hit = this.cached<[string, number][]>(key, FIAT_TTL_MS);
    if (hit) return new Map(hit);

    const body = await this.get<Record<string, Record<string, number>>>(
      `/simple/price?ids=usd-coin&vs_currencies=${codes.join(',')}`,
    );
    const quotes = body?.['usd-coin'] ?? {};
    const rates = new Map<string, number>();
    for (const code of codes) {
      const rate = quotes[code];
      if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0) {
        rates.set(code.toUpperCase(), rate);
      }
    }
    this.store(key, [...rates]);
    return rates;
  }

  private async get<T>(path: string): Promise<T | null> {
    try {
      const res = await fetch(`${this.base}${path}`, {
        headers: this.headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        this.logger.warn(`coingecko ${res.status} ${path.split('?')[0]}`);
        return null;
      }
      return (await res.json()) as T;
    } catch (err) {
      this.logger.warn(`coingecko request failed: ${(err as Error).message}`);
      return null;
    }
  }

  private cached<T>(key: string, ttl: number): T | null {
    const entry = this.cache.get(key);
    if (!entry || Date.now() - entry.at > ttl) return null;
    return entry.value as T;
  }

  private store(key: string, value: unknown): void {
    this.cache.set(key, { value, at: Date.now() });
  }
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** CoinGecko writes a revoked authority as "no" and an unknown one as null. */
function holdsAuthority(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  // Anything other than a recognisable "revoked" counts as held, so an
  // unexpected shape marks the token unsafe rather than safe.
  if (typeof value !== 'string') return true;
  const v = value.trim().toLowerCase();
  return v !== '' && v !== 'no' && v !== 'false';
}

interface SimpleTokenPriceBody {
  data?: {
    attributes?: {
      token_prices?: Record<string, string>;
      total_reserve_in_usd?: Record<string, string>;
      h24_volume_usd?: Record<string, string>;
      last_trade_timestamp?: Record<string, string>;
    };
  };
}

interface TokenInfoBody {
  data?: {
    attributes?: {
      symbol?: string;
      name?: string;
      image_url?: string;
      decimals?: number;
      freeze_authority?: string | null;
      mint_authority?: string | null;
      is_honeypot?: boolean | string;
      gt_verified?: boolean;
      holders?: {
        count?: number;
        distribution_percentage?: { top_10?: string };
      };
    };
  };
}

interface PoolsBody {
  data?: Array<{
    attributes?: {
      address?: string;
      reserve_in_usd?: string;
      pool_created_at?: string;
      transactions?: { h24?: { buys?: number; sells?: number } };
    };
  }>;
}
