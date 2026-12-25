import {
  Body,
  Controller,
  Get,
  HttpCode,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ConsumerAuthGuard } from '../../auth/consumer-auth.guard';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { NamedAccountsService } from './named-accounts.service';
import {
  NamedAccountChoice,
  type NamedAccountChoiceBody,
} from './named-accounts.types';

type ConsumerRequest = { user: { userId: string } };

@Controller('fiat/named-account')
@UseGuards(ConsumerAuthGuard)
export class NamedAccountsController {
  constructor(private readonly accounts: NamedAccountsService) {}

  @Get() view(@Req() req: ConsumerRequest) {
    return this.accounts.view(req.user.userId);
  }

  @Post() @HttpCode(200) open(
    @Req() req: ConsumerRequest,
    @Body(new ZodValidationPipe(NamedAccountChoice))
    input: NamedAccountChoiceBody,
  ) {
    return this.accounts.open(req.user.userId, input.autoConvert);
  }

  @Patch() choose(
    @Req() req: ConsumerRequest,
    @Body(new ZodValidationPipe(NamedAccountChoice))
    input: NamedAccountChoiceBody,
  ) {
    return this.accounts.setAutoConvert(req.user.userId, input.autoConvert);
  }

  @Post('convert') @HttpCode(200) convert(@Req() req: ConsumerRequest) {
    return this.accounts.convert(req.user.userId);
  }
}
