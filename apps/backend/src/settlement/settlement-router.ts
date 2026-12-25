import { Inject, Injectable } from '@nestjs/common';
import {
  SETTLEMENT_PROVIDERS,
  SettlementProvider,
  SettlementProviderName,
} from './settlement-provider.interface';
import { SettlementProviderUnavailableError } from './settlement.errors';

/**
 * Selects a SettlementProvider adapter by the Merchant's settlement
 * currency (at provisioning) or by the recorded provider name (at
 * settlement/confirmation/refund, from settlement_accounts.provider).
 *
 * The direct-USDC, PAJ and Blockradar adapters are registered in the
 * SETTLEMENT_PROVIDERS factory array (SettlementModule), so an NGN Merchant
 * routes to PAJ while it is enabled and to Blockradar otherwise. A currency
 * or provider name that no adapter serves gets a typed
 * SettlementProviderUnavailableError.
 */
@Injectable()
export class SettlementRouter {
  constructor(
    @Inject(SETTLEMENT_PROVIDERS)
    private readonly providers: SettlementProvider[],
  ) {}

  forCurrency(currency: string): SettlementProvider {
    const provider = this.providers.find((p) =>
      p.capabilities.currencies.includes(currency),
    );
    if (!provider) {
      throw new SettlementProviderUnavailableError(
        `no settlement provider registered for currency ${currency}`,
      );
    }
    return provider;
  }

  forProvider(name: SettlementProviderName): SettlementProvider {
    const provider = this.providers.find(
      (p) => p.capabilities.provider === name,
    );
    if (!provider) {
      throw new SettlementProviderUnavailableError(
        `no settlement provider registered with name ${name}`,
      );
    }
    return provider;
  }
}
