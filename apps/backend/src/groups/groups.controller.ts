import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { GROUP_MAX_MEMBERS } from '@prydd/smart-account';
import type { Request } from 'express';
import { z } from 'zod';
import { AllowEntry } from '../auth/allow-entry.decorator';
import { ConsumerAuthGuard } from '../auth/consumer-auth.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { JAR_ARTS } from '../earn/jars';
import {
  PresenceProofInvalidError,
  PresenceProofRequiredError,
} from '../transfer/transfer.errors';
import { GROUP_KINDS } from './groups';
import { GroupError, type GroupErrorCode } from './groups.errors';
import {
  GroupsService,
  type GroupInput,
  type PaymentInput,
} from './groups.service';

interface AuthenticatedRequest extends Request {
  user: { userId: string };
}

const raw = z.string().regex(/^[1-9]\d{0,17}$/);
/** 1 to 10,000 USDC. */
const dailyLimitRaw = raw.refine(
  (v) => BigInt(v) >= 1_000_000n && BigInt(v) <= 10_000_000_000n,
  { message: 'A daily limit is between 1 and 10,000 USDC' },
);
const name = z.string().trim().min(1).max(64);

export const CreateGroupSchema = z
  .object({
    name: z.string().trim().min(1).max(40),
    kind: z.enum(GROUP_KINDS),
    art: z.enum(JAR_ARTS),
    memberNames: z
      .array(name)
      .min(1)
      .max(GROUP_MAX_MEMBERS - 1),
    dailyLimitRaw,
  })
  .strict();

export const PreparePaymentSchema = z
  .object({
    recipientName: name.optional(),
    recipientAddress: z.string().trim().min(32).max(44).optional(),
    amountRaw: raw,
    note: z.string().trim().max(140).nullish(),
  })
  .strict()
  .refine((v) => !v.recipientName !== !v.recipientAddress, {
    message: 'Give either recipientName or recipientAddress',
  });

export const SubmitGroupSchema = z
  .object({
    signedTransactionBase64: z.string().min(1).max(4096),
    /** The device key's signature over the message, for money-moving kinds. */
    presenceProof: z.string().min(1).optional(),
  })
  .strict();
type SubmitGroupBody = z.infer<typeof SubmitGroupSchema>;

const STATUS: Record<GroupErrorCode, HttpStatus> = {
  GROUP_NOT_FOUND: HttpStatus.NOT_FOUND,
  GROUP_PAYMENT_NOT_FOUND: HttpStatus.NOT_FOUND,
  GROUP_NOT_CREATOR: HttpStatus.FORBIDDEN,
  GROUP_MEMBER_UNKNOWN: HttpStatus.BAD_REQUEST,
  GROUP_MEMBER_REPEATED: HttpStatus.BAD_REQUEST,
  GROUP_RECIPIENT_UNKNOWN: HttpStatus.BAD_REQUEST,
  GROUP_NOT_PREPARED: HttpStatus.BAD_REQUEST,
  GROUP_NEEDS_ACCOUNT: HttpStatus.CONFLICT,
  GROUP_LIMIT: HttpStatus.CONFLICT,
  GROUP_NOT_ACTIVE: HttpStatus.CONFLICT,
  GROUP_BALANCE_SHORT: HttpStatus.CONFLICT,
  GROUP_PAYMENT_NOT_WAITING: HttpStatus.CONFLICT,
  GROUP_OWN_PAYMENT: HttpStatus.CONFLICT,
  GROUP_ALREADY_DECIDED: HttpStatus.CONFLICT,
  GROUP_SETUP_INVALID: HttpStatus.CONFLICT,
  GROUP_CHANGED: HttpStatus.CONFLICT,
  GROUP_LEAVE_PENDING: HttpStatus.CONFLICT,
  GROUP_LEAVE_LIMIT: HttpStatus.TOO_MANY_REQUESTS,
  GROUP_LEAVE_NOT_EMPTY: HttpStatus.CONFLICT,
  GROUP_LEAVE_NOT_FOUND: HttpStatus.NOT_FOUND,
  GROUP_LEAVE_NOT_READY: HttpStatus.CONFLICT,
  GROUP_OWN_LEAVE: HttpStatus.CONFLICT,
  GROUP_CHAIN_FAILED: HttpStatus.BAD_GATEWAY,
  GROUP_STILL_CONFIRMING: HttpStatus.SERVICE_UNAVAILABLE,
};

@Controller('groups')
@UseGuards(ConsumerAuthGuard)
export class GroupsController {
  constructor(private readonly groups: GroupsService) {}

  @AllowEntry()
  @Get()
  list(@Req() req: AuthenticatedRequest) {
    return this.groups.list(req.user.userId).catch(rethrow);
  }

  @AllowEntry()
  @Get(':id')
  get(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.groups.get(req.user.userId, id).catch(rethrow);
  }

  @Post()
  create(
    @Req() req: AuthenticatedRequest,
    @Body(new ZodValidationPipe(CreateGroupSchema)) dto: GroupInput,
  ) {
    return this.groups.create(req.user.userId, dto).catch(rethrow);
  }

  @Post(':id/setup/prepare')
  @HttpCode(200)
  prepareSetup(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.groups.prepareSetup(req.user.userId, id).catch(rethrow);
  }

  @Post(':id/payments/prepare')
  @HttpCode(200)
  preparePayment(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(PreparePaymentSchema)) dto: PaymentInput,
  ) {
    return this.groups.preparePayment(req.user.userId, id, dto).catch(rethrow);
  }

  @Post(':id/payments/:paymentId/approve/prepare')
  @HttpCode(200)
  prepareApprove(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
  ) {
    return this.groups
      .prepareApprove(req.user.userId, id, paymentId)
      .catch(rethrow);
  }

  @Post(':id/payments/:paymentId/decline/prepare')
  @HttpCode(200)
  prepareDecline(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
  ) {
    return this.groups
      .prepareDecline(req.user.userId, id, paymentId)
      .catch(rethrow);
  }

  @Post(':id/leave/prepare')
  @HttpCode(200)
  prepareLeave(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.groups.prepareLeave(req.user.userId, id).catch(rethrow);
  }

  @Post(':id/leave/confirm/prepare')
  @HttpCode(200)
  prepareConfirmLeave(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.groups.prepareConfirmLeave(req.user.userId, id).catch(rethrow);
  }

  @Post(':id/leave/finish/prepare')
  @HttpCode(200)
  prepareFinishLeave(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.groups.prepareFinishLeave(req.user.userId, id).catch(rethrow);
  }

  @Post(':id/submit')
  @HttpCode(200)
  submit(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(SubmitGroupSchema)) dto: SubmitGroupBody,
  ) {
    return this.groups
      .submit(
        req.user.userId,
        id,
        dto.signedTransactionBase64,
        dto.presenceProof,
      )
      .catch(rethrow);
  }
}

function rethrow(err: unknown): never {
  if (err instanceof GroupError)
    throw new HttpException(
      { code: err.code, message: err.message, ...err.detail },
      STATUS[err.code],
    );
  // 428: a precondition the phone can go and satisfy, as for a send.
  if (err instanceof PresenceProofRequiredError)
    throw new HttpException(
      { code: err.code, message: err.message },
      HttpStatus.PRECONDITION_REQUIRED,
    );
  if (err instanceof PresenceProofInvalidError)
    throw new HttpException(
      { code: err.code, message: err.message },
      HttpStatus.FORBIDDEN,
    );
  throw err;
}
