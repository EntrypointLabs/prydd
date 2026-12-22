import { Module, Global } from '@nestjs/common';
import { DbService } from './db.service';
import { InboundWebhookDedupe } from './inbound-webhook-dedupe';
import { IdleJobGate } from './idle-job-gate';

@Global()
@Module({
  providers: [DbService, InboundWebhookDedupe, IdleJobGate],
  exports: [DbService, InboundWebhookDedupe, IdleJobGate],
})
export class DbModule {}
