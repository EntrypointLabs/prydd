import { SendLimitsModule } from '../transfer/send-limits';
import { Module } from '@nestjs/common';
import { CapabilityModule } from '../capability/capability.module';
import { SettlementModule } from '../settlement/settlement.module';
import { TransferModule } from '../transfer/transfer.module';
import { PendingPaymentController } from './pending-payment.controller';
import { PaymentModule } from './payment.module';

/**
 * The app's half of a Payment too large for Checkout to finish.
 *
 * Its own module rather than a controller on PaymentModule: both Capability and
 * Settlement already import PaymentModule, so hanging this off it would make
 * the graph circular. Nothing imports this one.
 */
@Module({
  // TransferModule checks the device key's presence proof, as for a send.
  imports: [
    SendLimitsModule,
    PaymentModule,
    CapabilityModule,
    SettlementModule,
    TransferModule,
  ],
  controllers: [PendingPaymentController],
})
export class PendingPaymentModule {}
