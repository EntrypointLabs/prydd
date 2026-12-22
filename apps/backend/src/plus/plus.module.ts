import { Module } from '@nestjs/common';
import { PlusController } from './plus.controller';
import { PlusService } from './plus.service';

/** GET /plus, and membership for the routes whose fees it lowers. */
@Module({
  controllers: [PlusController],
  providers: [PlusService],
  exports: [PlusService],
})
export class PlusModule {}
