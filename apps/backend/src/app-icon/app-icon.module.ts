import { Module } from '@nestjs/common';
import { AppIconController } from './app-icon.controller';

/** GET /app-icon. */
@Module({
  controllers: [AppIconController],
})
export class AppIconModule {}
