import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { Request } from 'express';
import { AllowEntry } from '../auth/allow-entry.decorator';
import { ConsumerAuthGuard } from '../auth/consumer-auth.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { JAR_ARTS } from './jars';
import { JarsService, type JarInput } from './jars.service';

interface AuthenticatedRequest extends Request {
  user: { userId: string };
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const minor = z.string().regex(/^[1-9]\d{0,17}$/);

export const CreateJarSchema = z
  .object({
    name: z.string().trim().min(1).max(40),
    art: z.enum(JAR_ARTS),
    targetMinor: minor.nullish(),
    keepUntil: day.nullish(),
  })
  .strict();
export const UpdateJarSchema = CreateJarSchema.partial().strict();

@Controller('jars')
@UseGuards(ConsumerAuthGuard)
export class JarsController {
  constructor(private readonly jars: JarsService) {}

  @AllowEntry()
  @Get()
  list(@Req() req: AuthenticatedRequest) {
    return this.jars.list(req.user.userId);
  }

  @AllowEntry()
  @Get(':id')
  get(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.jars.get(req.user.userId, id);
  }

  @Post()
  create(
    @Req() req: AuthenticatedRequest,
    @Body(new ZodValidationPipe(CreateJarSchema)) dto: JarInput,
  ) {
    return this.jars.create(req.user.userId, dto);
  }

  @Patch(':id')
  update(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateJarSchema)) dto: Partial<JarInput>,
  ) {
    return this.jars.update(req.user.userId, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  close(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.jars.close(req.user.userId, id);
  }
}
