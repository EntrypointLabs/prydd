import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  earnAsset,
  sharesValue,
  type EarnExchangeRate,
} from '@prydd/smart-account';
import { EarnService } from './earn.service';
import {
  JAR_RECORDS,
  type Jar,
  type JarMoveRow,
  type JarRecords,
} from './jar-records';
import {
  JAR_PROVIDER,
  jarEarned,
  jarHoldings,
  keptUntilAfter,
  type JarArt,
} from './jars';

/** Enough for every goal a person keeps; a cap so a list never runs away. */
const MAX_OPEN_JARS = 20;
const MAX_KEEP_DAYS = 5 * 366;

export interface JarInput {
  name: string;
  art: JarArt;
  targetMinor?: string | null;
  keepUntil?: string | null;
}

function utcDay(date: Date) {
  return date.toISOString().slice(0, 10);
}

@Injectable()
export class JarsService {
  constructor(
    @Inject(JAR_RECORDS) private readonly records: JarRecords,
    private readonly earn: EarnService,
  ) {}

  private view(
    jar: Jar,
    moves: JarMoveRow[],
    price: EarnExchangeRate | null,
    now: Date,
  ) {
    const holding = jarHoldings(moves);
    const value = price ? sharesValue(holding.shares, price) : null;
    return {
      id: jar.id,
      name: jar.name,
      art: jar.art,
      targetMinor: jar.targetMinor,
      keepUntil: jar.keepUntil,
      kept: keptUntilAfter(jar.keepUntil, now),
      valueMinor: value?.toString() ?? null,
      availableMinor: price
        ? sharesValue(holding.available, price).toString()
        : null,
      earnedMinor: price ? jarEarned(holding, price).toString() : null,
      pending: moves.some((m) => m.status === 'pending'),
      createdAt: jar.createdAt.toISOString(),
    };
  }

  async list(userId: string) {
    // The market read reconciles pending moves, so the moves read after it.
    const market = await this.earn.jarMarket(userId);
    const jars = await this.records.open(userId);
    const moves = await this.records.moves(
      userId,
      jars.map((j) => j.id),
    );
    const now = new Date();
    const views = jars.map((jar) =>
      this.view(
        jar,
        moves.filter((m) => m.jarId === jar.id),
        market?.price ?? null,
        now,
      ),
    );
    const total = views.reduce(
      (n, v) =>
        n === null || v.valueMinor === null ? null : n + BigInt(v.valueMinor),
      0n as bigint | null,
    );
    return {
      jars: views,
      totalMinor: total?.toString() ?? null,
      apy: market?.apy ?? null,
      depositableMinor: market?.depositable.toString() ?? '0',
      depositsOpen: market?.depositsOpen ?? false,
      withdrawalsOpen: market?.withdrawalsOpen ?? false,
    };
  }

  async get(userId: string, jarId: string) {
    const market = await this.earn.jarMarket(userId);
    const jar = await this.open(userId, jarId);
    const moves = await this.records.moves(userId, [jar.id]);
    return {
      ...this.view(jar, moves, market?.price ?? null, new Date()),
      apy: market?.apy ?? null,
      depositableMinor: market?.depositable.toString() ?? '0',
      depositsOpen: market?.depositsOpen ?? false,
      withdrawalsOpen: market?.withdrawalsOpen ?? false,
      activity: moves
        .filter((m) => m.status !== 'failed')
        .reverse()
        .map((m) => ({
          signature: m.signature,
          direction: m.action === 'deposit' ? 'in' : 'out',
          status: m.status,
          amountMinor:
            m.cashDeltaRaw === null
              ? null
              : (BigInt(m.cashDeltaRaw) < 0n
                  ? -BigInt(m.cashDeltaRaw)
                  : BigInt(m.cashDeltaRaw)
                ).toString(),
          penaltyMinor: m.penaltyRaw,
          at: (m.confirmedAt ?? m.createdAt).toISOString(),
        })),
    };
  }

  private async open(userId: string, jarId: string) {
    const jar = await this.records.find(userId, jarId);
    if (!jar || jar.closedAt) throw new NotFoundException('No such jar');
    return jar;
  }

  private static checkKeepUntil(keepUntil: string, now: Date) {
    const today = utcDay(now);
    const latest = utcDay(new Date(now.getTime() + MAX_KEEP_DAYS * 86_400_000));
    if (keepUntil <= today || keepUntil > latest)
      throw new BadRequestException({
        code: 'JAR_KEEP_UNTIL_INVALID',
        message: 'Choose a date from tomorrow, up to five years ahead',
      });
  }

  async create(userId: string, input: JarInput) {
    const open = await this.records.open(userId);
    if (open.length >= MAX_OPEN_JARS)
      throw new ConflictException({
        code: 'JAR_LIMIT',
        message: `You can have up to ${MAX_OPEN_JARS} jars`,
      });
    if (input.keepUntil)
      JarsService.checkKeepUntil(input.keepUntil, new Date());
    const jar = await this.records.create(userId, {
      name: input.name.trim(),
      art: input.art,
      targetMinor: input.targetMinor ?? null,
      keepUntil: input.keepUntil ?? null,
      provider: JAR_PROVIDER,
      mint: earnAsset(JAR_PROVIDER, 'USDC').mint.toBase58(),
    });
    return this.view(jar, [], null, new Date());
  }

  async update(userId: string, jarId: string, input: Partial<JarInput>) {
    const jar = await this.open(userId, jarId);
    const now = new Date();
    if (input.keepUntil !== undefined) {
      const kept = keptUntilAfter(jar.keepUntil, now);
      // The date is the promise the Jar was made with: while it holds it can
      // only be pushed later, never brought forward or dropped.
      if (kept && (!input.keepUntil || input.keepUntil < jar.keepUntil!))
        throw new ConflictException({
          code: 'JAR_KEPT',
          keepUntil: jar.keepUntil,
          message: `This jar is kept until ${jar.keepUntil}. You can only move the date later.`,
        });
      if (input.keepUntil && input.keepUntil !== jar.keepUntil)
        JarsService.checkKeepUntil(input.keepUntil, now);
    }
    const updated = await this.records.update(userId, jarId, {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.art !== undefined ? { art: input.art } : {}),
      ...(input.targetMinor !== undefined
        ? { targetMinor: input.targetMinor }
        : {}),
      ...(input.keepUntil !== undefined ? { keepUntil: input.keepUntil } : {}),
    });
    if (!updated) throw new NotFoundException('No such jar');
    return this.get(userId, jarId);
  }

  async close(userId: string, jarId: string) {
    await this.earn.jarMarket(userId);
    const jar = await this.open(userId, jarId);
    const moves = await this.records.moves(userId, [jar.id]);
    if (
      jarHoldings(moves).shares > 0n ||
      moves.some((m) => m.status === 'pending') ||
      !(await this.records.close(userId, jarId))
    )
      throw new ConflictException({
        code: 'JAR_NOT_EMPTY',
        message: 'Move the money out of this jar before closing it',
      });
  }
}
