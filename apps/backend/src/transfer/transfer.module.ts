import { Module } from '@nestjs/common';
import { TransferController } from './transfer.controller';
import { TransferService } from './transfer.service';
import { NewRecipientFeeModule } from './new-recipient-fee';
import { SendLimitsModule } from './send-limits';
import { ScheduledChainModule } from '../scheduled/scheduled-chain.module';
import { AccountModule } from '../account/account.module';
import { SolanaModule } from '../solana/solana.module';
import { TokensModule } from '../tokens/tokens.module';
import { AccountEventsModule } from '../activity/account-events.module';
import { ActivityModule } from '../activity/activity.module';
import { TurnkeyModule } from '../turnkey/turnkey.module';
import { PreparedModule } from '../prepared/prepared.module';
import { RampActivityModule } from '../fiat/ramp-activity';
import { FeePayerWatchModule } from '../settlement/fee-payer-watch';
import { PricesModule } from '../prices/prices.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TimeLockController } from './time-lock.controller';
import { TimeLockService } from './time-lock';

/**
 * prepare/submit/list endpoints at /transfers/*. DbModule is @Global so
 * it is not imported explicitly; SolanaModule exports SOLANA_RPC, which
 * the service consumes for blockhash + ATA-existence reads + submit.
 */
@Module({
  // TokensModule names the mints on a page of activity. TurnkeyModule carries
  // the enrolled device keys a Spend's presence proof is checked against.
  // ActivityModule's reconciler is armed by a submit and caught up by a list.
  imports: [
    SolanaModule,
    AccountModule,
    TokensModule,
    AccountEventsModule,
    ActivityModule,
    TurnkeyModule,
    PreparedModule,
    // Names the naira order behind a deposit or bank send.
    RampActivityModule,
    FeePayerWatchModule,
    // Values a send in dollars at the moment it is submitted.
    PricesModule,
    SendLimitsModule,
    NewRecipientFeeModule,
    // Opens Prydd's own account for a token a fee is paid in.
    ScheduledChainModule,
    NotificationsModule,
  ],
  controllers: [TransferController, TimeLockController],
  providers: [TransferService, TimeLockService],
  exports: [TransferService],
})
export class TransferModule {}
