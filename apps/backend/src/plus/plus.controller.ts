import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { AllowEntry } from '../auth/allow-entry.decorator';
import { ConsumerAuthGuard } from '../auth/consumer-auth.guard';
import type { PlusStatus } from './plus';
import { PlusService } from './plus.service';

interface AuthenticatedRequest extends Request {
  user: { userId: string };
}

@Controller('plus')
export class PlusController {
  constructor(private readonly plus: PlusService) {}

  @Get()
  @AllowEntry()
  @UseGuards(ConsumerAuthGuard)
  status(@Req() req: AuthenticatedRequest): Promise<PlusStatus> {
    return this.plus.status(req.user.userId);
  }
}
