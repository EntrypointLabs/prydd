import {
  Body,
  Controller,
  Get,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';

import { ConsumerAuthGuard } from '../auth/consumer-auth.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { HOLD_SECONDS, LOCK_FROM_USD, TimeLockService } from './time-lock';

const oneOf = (values: readonly number[]) =>
  z.number().refine((value) => values.includes(value));

export const SetTimeLockSchema = z.object({
  lock: z
    .object({
      fromUsd: oneOf(LOCK_FROM_USD),
      delaySeconds: oneOf(HOLD_SECONDS),
    })
    .nullable(),
});
type SetTimeLockRequest = z.infer<typeof SetTimeLockSchema>;

interface AuthenticatedRequest extends Request {
  user: { userId: string };
}

@Controller('time-lock')
@UseGuards(ConsumerAuthGuard)
export class TimeLockController {
  constructor(private readonly timeLocks: TimeLockService) {}

  @Get()
  get(@Req() req: AuthenticatedRequest) {
    return this.timeLocks.get(req.user.userId);
  }

  @Put()
  set(
    @Req() req: AuthenticatedRequest,
    @Body(new ZodValidationPipe(SetTimeLockSchema)) dto: SetTimeLockRequest,
  ) {
    return this.timeLocks.set(req.user.userId, dto.lock);
  }

  @Post('keep')
  keep(@Req() req: AuthenticatedRequest) {
    return this.timeLocks.keep(req.user.userId);
  }
}
