import { Module } from '@nestjs/common';

import { SettlementAuthorityModule } from '../settlement/settlement-authority.module';
import { Web3ScheduledChain } from './scheduled-chain.web3';
import { SCHEDULED_CHAIN } from './scheduled.interface';

@Module({
  imports: [SettlementAuthorityModule],
  providers: [{ provide: SCHEDULED_CHAIN, useClass: Web3ScheduledChain }],
  exports: [SCHEDULED_CHAIN],
})
export class ScheduledChainModule {}
