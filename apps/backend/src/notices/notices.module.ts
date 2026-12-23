import { Module } from '@nestjs/common';
import { NoticesController } from './notices.controller';

/** GET /notices. */
@Module({
  controllers: [NoticesController],
})
export class NoticesModule {}
