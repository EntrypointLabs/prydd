import { Module } from '@nestjs/common';

import { SpendModule } from '../account/spend.module';
import { ActivityModule } from '../activity/activity.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PricesModule } from '../prices/prices.module';
import { SettlementAuthorityModule } from '../settlement/settlement-authority.module';
import { SendLimitsModule } from '../transfer/send-limits';
import { Web3ScheduledChain } from './scheduled-chain.web3';
import { ScheduledTransfersController } from './scheduled.controller';
import { SCHEDULED_CHAIN } from './scheduled.interface';
import { ScheduledTransfersRunner } from './scheduled.runner';
import { ScheduledTransfersService } from './scheduled.service';

@Module({
  imports: [
    SpendModule,
    SettlementAuthorityModule,
    NotificationsModule,
    PricesModule,
    SendLimitsModule,
    // Its reconciler finalises a sent run's Activity row.
    ActivityModule,
  ],
  controllers: [ScheduledTransfersController],
  providers: [
    ScheduledTransfersService,
    ScheduledTransfersRunner,
    { provide: SCHEDULED_CHAIN, useClass: Web3ScheduledChain },
  ],
})
export class ScheduledTransfersModule {}
