import { Module } from '@nestjs/common';

import { AttestationModule } from '../attestation/attestation.module';
import { DbModule } from '../db/db.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TurnkeyModule } from '../turnkey/turnkey.module';
import { DEVICE_STORE, DrizzleDeviceStore } from './device.store';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';

@Module({
  imports: [DbModule, AttestationModule, TurnkeyModule, NotificationsModule],
  controllers: [DevicesController],
  providers: [
    { provide: DEVICE_STORE, useClass: DrizzleDeviceStore },
    DevicesService,
  ],
})
export class DevicesModule {}
