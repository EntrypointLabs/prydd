import { Module } from '@nestjs/common';
import { CheckoutGuardSigner } from './checkout-guard.signer';

@Module({
  providers: [CheckoutGuardSigner],
  exports: [CheckoutGuardSigner],
})
export class CheckoutGuardModule {}
