import { Module } from '@nestjs/common';
import { DbModule } from '../db/db.module';
import { EarnModule } from '../earn/earn.module';
import { FxModule } from '../fx/fx.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { RedisModule } from '../redis/redis.module';
import {
  CAMPAIGN_RECIPIENTS,
  DrizzleCampaignRecipients,
} from './campaign-recipients';
import { CampaignSender } from './campaign-sender.service';

@Module({
  imports: [DbModule, EarnModule, FxModule, NotificationsModule, RedisModule],
  providers: [
    CampaignSender,
    { provide: CAMPAIGN_RECIPIENTS, useClass: DrizzleCampaignRecipients },
  ],
})
export class CampaignsModule {}
