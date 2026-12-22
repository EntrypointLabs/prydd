import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { IdleJobGate } from '../db/idle-job-gate';
import { ScheduledTransfersService } from './scheduled.service';

/**
 * Sends what is due each minute. One pass at a time: a pass still sending
 * when the next fires is left to finish rather than raced.
 */
@Injectable()
export class ScheduledTransfersRunner {
  private running = false;

  constructor(
    private readonly scheduled: ScheduledTransfersService,
    private readonly idle: IdleJobGate,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.idle.run('scheduled-transfers', () => this.scheduled.tick());
    } finally {
      this.running = false;
    }
  }
}
