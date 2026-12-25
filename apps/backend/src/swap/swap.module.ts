import { SendLimitsModule } from '../transfer/send-limits';
import { Module } from '@nestjs/common';

import { SpendModule } from '../account/spend.module';
import { SettlementAuthorityModule } from '../settlement/settlement-authority.module';
import { JupiterSwapAdapter } from './jupiter-swap.adapter';
import { Web3SwapChain } from './swap-chain.web3';
import { SwapController } from './swap.controller';
import { DrizzleSwapRecords } from './swap-records.drizzle';
import { SWAP_CHAIN, SWAP_PROVIDER, SWAP_RECORDS } from './swap.interface';
import { SwapService } from './swap.service';
import { SwapTokensModule } from './swap-tokens.module';
import { FiatOrderPayees, SWAP_PAYEES } from './swap-payees';
import { FIAT_STORE, PgFiatStore } from '../fiat/fiat.repository';
import { PlusModule } from '../plus/plus.module';

@Module({
  imports: [
    SendLimitsModule,
    SpendModule,
    SettlementAuthorityModule,
    PlusModule,
    SwapTokensModule,
  ],
  controllers: [SwapController],
  providers: [
    SwapService,
    { provide: SWAP_PROVIDER, useClass: JupiterSwapAdapter },
    { provide: SWAP_CHAIN, useClass: Web3SwapChain },
    { provide: SWAP_RECORDS, useClass: DrizzleSwapRecords },
    { provide: FIAT_STORE, useClass: PgFiatStore },
    { provide: SWAP_PAYEES, useClass: FiatOrderPayees },
  ],
})
export class SwapModule {}
