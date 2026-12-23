import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';

import { ConsumerAuthGuard } from '../auth/consumer-auth.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
  ApproveRunsSchema,
  BankSentSchema,
  ConfirmCancelSchema,
  CreateBankScheduleSchema,
  CreateWalletScheduleSchema,
  FeeQuerySchema,
  type ApproveRunsRequest,
  type BankSentRequest,
  type ConfirmCancelRequest,
  type CreateBankScheduleRequest,
  type CreateWalletScheduleRequest,
  type FeeQuery,
  HoldSchema,
  type HoldRequest,
} from './dtos';
import { ScheduledTransfersService } from './scheduled.service';

interface AuthenticatedRequest extends Request {
  user: { userId: string };
}

@Controller('scheduled-transfers')
@UseGuards(ConsumerAuthGuard)
export class ScheduledTransfersController {
  constructor(private readonly scheduled: ScheduledTransfersService) {}

  @Get()
  list(@Req() req: AuthenticatedRequest) {
    return this.scheduled.list(req.user.userId);
  }

  @Get('fee')
  async fee(@Query(new ZodValidationPipe(FeeQuerySchema)) query: FeeQuery) {
    return { feeRaw: await this.scheduled.fee(query.mint, query.amountRaw) };
  }

  @Get('held')
  held(@Req() req: AuthenticatedRequest) {
    return this.scheduled.held(req.user.userId);
  }

  @Get(':id')
  get(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.scheduled.get(req.user.userId, id);
  }

  @Post()
  createWallet(
    @Req() req: AuthenticatedRequest,
    @Body(new ZodValidationPipe(CreateWalletScheduleSchema))
    dto: CreateWalletScheduleRequest,
  ) {
    return this.scheduled.createWallet(req.user.userId, dto);
  }

  @Post('hold')
  hold(
    @Req() req: AuthenticatedRequest,
    @Body(new ZodValidationPipe(HoldSchema)) dto: HoldRequest,
  ) {
    return this.scheduled.hold(req.user.userId, dto);
  }

  @Post('bank')
  createBank(
    @Req() req: AuthenticatedRequest,
    @Body(new ZodValidationPipe(CreateBankScheduleSchema))
    dto: CreateBankScheduleRequest,
  ) {
    return this.scheduled.createBank(req.user.userId, dto);
  }

  @Post(':id/approve')
  approve(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(ApproveRunsSchema)) dto: ApproveRunsRequest,
  ) {
    return this.scheduled.approve(req.user.userId, id, dto.runs);
  }

  @Post(':id/extend')
  extend(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.scheduled.extend(req.user.userId, id);
  }

  @Post(':id/cancel')
  cancel(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.scheduled.cancel(req.user.userId, id);
  }

  @Post(':id/cancel/confirm')
  confirmCancel(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(ConfirmCancelSchema)) dto: ConfirmCancelRequest,
  ) {
    return this.scheduled.confirmCancel(req.user.userId, id, dto.closes);
  }

  @Post('runs/:runId/retry')
  retry(@Req() req: AuthenticatedRequest, @Param('runId') runId: string) {
    return this.scheduled.retry(req.user.userId, runId);
  }

  @Post('runs/:runId/bank-sent')
  bankSent(
    @Req() req: AuthenticatedRequest,
    @Param('runId') runId: string,
    @Body(new ZodValidationPipe(BankSentSchema)) dto: BankSentRequest,
  ) {
    return this.scheduled.bankSent(req.user.userId, runId, dto.fiatOrderId);
  }
}
