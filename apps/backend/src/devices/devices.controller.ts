import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';

import {
  AttestationNonceError,
  AttestationRejectedError,
} from '../attestation/attestation.errors';
import { ConsumerAuthGuard } from '../auth/consumer-auth.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { DeviceLinkError } from './devices.errors';
import { DevicesService } from './devices.service';
import {
  ApproveLinkRequestSchema,
  CreateLinkRequestSchema,
  type ApproveLinkRequestDto,
  type CreateLinkRequestDto,
} from './dtos';

interface AuthenticatedRequest extends Request {
  user: { userId: string; walletAddress: string };
}

const STATUS: Record<DeviceLinkError['code'], HttpStatus> = {
  NO_ACCOUNT: HttpStatus.NOT_FOUND,
  ALREADY_LINKED: HttpStatus.CONFLICT,
  REQUEST_NOT_FOUND: HttpStatus.NOT_FOUND,
  REQUEST_CLOSED: HttpStatus.GONE,
  KEY_NOT_ADDED: HttpStatus.CONFLICT,
  DEVICE_NOT_FOUND: HttpStatus.NOT_FOUND,
  KEY_STILL_PRESENT: HttpStatus.CONFLICT,
  LAST_DEVICE: HttpStatus.CONFLICT,
};

/**
 * Closed to entry sessions: a phone that only proved the email can look, and
 * asking to approve for the Account needs the passkey.
 */
@Controller('devices')
@UseGuards(ConsumerAuthGuard)
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Get()
  async list(@Req() req: AuthenticatedRequest) {
    return {
      devices: await this.run(() => this.devices.list(req.user.userId)),
    };
  }

  @Get('signer-keys')
  signerKeys(@Req() req: AuthenticatedRequest) {
    return this.run(() => this.devices.signerKeys(req.user.userId));
  }

  @Post(':id/removal')
  @HttpCode(HttpStatus.NO_CONTENT)
  async startRemoval(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    await this.run(() => this.devices.startRemoval(req.user.userId, id));
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    await this.run(() => this.devices.confirmRemoval(req.user.userId, id));
  }

  @Post('link-requests')
  createRequest(
    @Req() req: AuthenticatedRequest,
    @Body(new ZodValidationPipe(CreateLinkRequestSchema))
    body: CreateLinkRequestDto,
  ) {
    return this.run(() => this.devices.requestLink(req.user.userId, body));
  }

  @Get('link-requests')
  async pending(@Req() req: AuthenticatedRequest) {
    return {
      requests: await this.run(() =>
        this.devices.pendingRequests(req.user.userId),
      ),
    };
  }

  @Get('link-requests/:id')
  status(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.run(() => this.devices.requestStatus(req.user.userId, id));
  }

  @Post('link-requests/:id/approve')
  @HttpCode(HttpStatus.NO_CONTENT)
  async approve(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(ApproveLinkRequestSchema))
    body: ApproveLinkRequestDto,
  ) {
    await this.run(() => this.devices.approve(req.user.userId, id, body));
  }

  @Post('link-requests/:id/decline')
  @HttpCode(HttpStatus.NO_CONTENT)
  async decline(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    await this.run(() => this.devices.decline(req.user.userId, id));
  }

  private async run<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if (err instanceof DeviceLinkError) {
        throw new HttpException(
          { code: err.code, message: err.message },
          STATUS[err.code],
        );
      }
      if (
        err instanceof AttestationNonceError ||
        err instanceof AttestationRejectedError
      ) {
        throw new HttpException(
          { code: err.code, message: err.message },
          HttpStatus.UNAUTHORIZED,
        );
      }
      throw err;
    }
  }
}
