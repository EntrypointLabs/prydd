import {
  Inject,
  Injectable,
  Logger,
  Module,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PricesModule } from '../prices/prices.module';
import {
  TOKEN_PRICE_PROVIDER,
  type TokenPriceProvider,
} from '../prices/token-price.interface';
import { SwapTokensModule } from '../swap/swap-tokens.module';
import {
  SWAP_TOKEN_DIRECTORY,
  type SwapTokenDirectory,
} from '../swap/swap-tokens.interface';

/** What opening a new recipient's token account costs, in dollars. */
const FEE_USD = 0.1;

/** How far the price may move after the fee was shown before it changes. */
const QUOTE_DRIFT_PERCENT = 10n;

export function priceUnavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'PRICE_UNAVAILABLE',
    message: 'We could not get a price for this token. Try again shortly.',
  });
}

/** The fee in a token's smallest units, or the one already shown when close. */
export function newRecipientFeeIn(
  usdPrice: number | undefined,
  decimals: number,
  shownRaw?: string,
): bigint {
  if (!usdPrice || usdPrice <= 0) throw priceUnavailable();
  const usd = Math.abs(usdPrice - 1) < 0.02 ? 1 : usdPrice;
  const fee = BigInt(Math.ceil((FEE_USD / usd) * 10 ** decimals));
  if (shownRaw === undefined) return fee;
  const shown = BigInt(shownRaw);
  const moved = shown > fee ? shown - fee : fee - shown;
  return moved * 100n <= fee * QUOTE_DRIFT_PERCENT ? shown : fee;
}

/**
 * Prices the new recipient fee in the token being sent.
 *
 * The recipient can keep the rent Prydd pays, so the fee has to be worth
 * something. Anyone can mint a token and give it a price, so only verified
 * tokens can pay it.
 */
@Injectable()
export class NewRecipientFees {
  private readonly logger = new Logger(NewRecipientFees.name);

  constructor(
    @Inject(TOKEN_PRICE_PROVIDER) private readonly prices: TokenPriceProvider,
    @Inject(SWAP_TOKEN_DIRECTORY)
    private readonly directory: SwapTokenDirectory,
    private readonly config: ConfigService,
  ) {}

  /** Null for a token that cannot pay it. */
  async quote(
    mint: string,
    decimals: number,
    shownRaw?: string,
  ): Promise<bigint | null> {
    if (!this.isDollar(mint) && !(await this.isVerified(mint))) return null;
    const price = (await this.prices.getUsdPrices([mint])).get(mint);
    return newRecipientFeeIn(price?.usdPrice, decimals, shownRaw);
  }

  private isDollar(mint: string): boolean {
    return [
      this.config.get<string>('EXPO_PUBLIC_USDC_MINT_ADDRESS'),
      this.config.get<string>('EXPO_PUBLIC_USDT_MINT_ADDRESS'),
    ].includes(mint);
  }

  private async isVerified(mint: string): Promise<boolean> {
    try {
      const found = await this.directory.search(mint);
      return found.some(
        (token) => token.mint === mint && token.trust === 'verified',
      );
    } catch (err) {
      this.logger.warn(`transfer.fee.directory_unavailable mint=${mint}`, err);
      throw priceUnavailable();
    }
  }
}

@Module({
  imports: [PricesModule, SwapTokensModule],
  providers: [NewRecipientFees],
  exports: [NewRecipientFees],
})
export class NewRecipientFeeModule {}
