import { ConfigService } from '@nestjs/config';
import { CoinGeckoClient } from './coingecko.client';

describe('CoinGecko checkout prices', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('requests and parses the last trade time needed for eligibility', async () => {
    const request = jest.spyOn(global, 'fetch').mockResolvedValue(
      Response.json({
        data: {
          attributes: {
            token_prices: { mint: '610' },
            total_reserve_in_usd: { mint: '4400000' },
            last_trade_timestamp: { mint: '1797352473' },
          },
        },
      }),
    );
    const prices = await new CoinGeckoClient(new ConfigService()).tokenPrices([
      'mint',
    ]);
    const url = new URL(request.mock.calls[0][0] as string);
    expect(url.searchParams.get('include_inactive_source')).toBe('true');
    expect(url.searchParams.get('include_total_reserve_in_usd')).toBe('true');
    expect(prices.get('mint')?.lastTradeAt).toBe(1797352473);
  });
});
