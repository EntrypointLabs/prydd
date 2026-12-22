import {
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ConsumerAuthGuard } from '../../auth/consumer-auth.guard';
import { NamedAccountsService } from './named-accounts.service';

type ConsumerRequest = { user: { userId: string } };

@Controller('fiat/named-account')
@UseGuards(ConsumerAuthGuard)
export class NamedAccountsController {
  constructor(private readonly accounts: NamedAccountsService) {}

  @Get() view(@Req() req: ConsumerRequest) {
    return this.accounts.view(req.user.userId);
  }

  @Post() @HttpCode(200) open(@Req() req: ConsumerRequest) {
    return this.accounts.open(req.user.userId);
  }
}
