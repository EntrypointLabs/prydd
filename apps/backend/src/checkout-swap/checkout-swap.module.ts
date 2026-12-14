import { Module } from '@nestjs/common';

import { SpendModule } from '../account/spend.module';
import { CoinGeckoModule } from '../coingecko/coingecko.module';
import { CheckoutGuardModule } from '../settlement/checkout-guard.module';
import { SettlementAuthorityModule } from '../settlement/settlement-authority.module';
import { SolanaModule } from '../solana/solana.module';
import { JupiterSwapAdapter } from '../swap/jupiter-swap.adapter';
import { Web3SwapChain } from '../swap/swap-chain.web3';
import { SWAP_CHAIN, SWAP_PROVIDER } from '../swap/swap.interface';
import { CheckoutSwapService } from './checkout-swap.service';
import { PayWithService } from './pay-with.service';

/**
 * Paying a merchant from any held token. Binds its own Jupiter adapter and
 * swap chain rather than reaching into SwapModule, which keeps them private.
 */
@Module({
  imports: [
    SolanaModule,
    SpendModule,
    SettlementAuthorityModule,
    CoinGeckoModule,
    CheckoutGuardModule,
  ],
  providers: [
    PayWithService,
    CheckoutSwapService,
    { provide: SWAP_PROVIDER, useClass: JupiterSwapAdapter },
    { provide: SWAP_CHAIN, useClass: Web3SwapChain },
  ],
  exports: [PayWithService, CheckoutSwapService],
})
export class CheckoutSwapModule {}
