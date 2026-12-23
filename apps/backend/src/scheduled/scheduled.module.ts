import { Module } from '@nestjs/common';

import { SpendModule } from '../account/spend.module';
import { ActivityModule } from '../activity/activity.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PricesModule } from '../prices/prices.module';
import { NewRecipientFeeModule } from '../transfer/new-recipient-fee';
import { SendLimitsModule } from '../transfer/send-limits';
import { ScheduledChainModule } from './scheduled-chain.module';
import { ScheduledTransfersController } from './scheduled.controller';
import { ScheduledTransfersRunner } from './scheduled.runner';
import { ScheduledTransfersService } from './scheduled.service';

@Module({
  imports: [
    SpendModule,
    ScheduledChainModule,
    NewRecipientFeeModule,
    NotificationsModule,
    PricesModule,
    SendLimitsModule,
    // Its reconciler finalises a sent run's Activity row.
    ActivityModule,
  ],
  controllers: [ScheduledTransfersController],
  providers: [ScheduledTransfersService, ScheduledTransfersRunner],
})
export class ScheduledTransfersModule {}
