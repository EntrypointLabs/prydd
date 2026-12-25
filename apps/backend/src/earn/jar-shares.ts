import { ConflictException, Injectable, Module } from '@nestjs/common';
import { and, eq, isNotNull, ne } from 'drizzle-orm';
import { EARN_USDC, earnAsset } from '@prydd/smart-account';
import { DbService } from '../db/db.service';
import { earnOperations } from '../db/schema';
import { JAR_PROVIDER } from './jars';

const JAR_RECEIPT = earnAsset(JAR_PROVIDER, 'USDC').receipt.toBase58();

/** The token a Jar's money sits in while it earns. */
export function isJarReceipt(mint: string): boolean {
  return mint === JAR_RECEIPT;
}

/**
 * Jar money leaves only through its Jar, where a kept Jar's early-break
 * charge is taken. Its shares are an ordinary token on chain, so every other
 * way out of the Account asks here first, both when it is prepared and again
 * before Prydd pays for it.
 */
@Injectable()
export class JarSharesService {
  constructor(private readonly db: DbService) {}

  async assertMovable(userId: string, mint: string): Promise<void> {
    if (!isJarReceipt(mint)) return;
    const moves = await this.db.client
      .select({
        status: earnOperations.status,
        shareDeltaRaw: earnOperations.shareDeltaRaw,
      })
      .from(earnOperations)
      .where(
        and(
          eq(earnOperations.userId, userId),
          eq(earnOperations.provider, JAR_PROVIDER),
          eq(earnOperations.mint, EARN_USDC.toBase58()),
          isNotNull(earnOperations.jarId),
          ne(earnOperations.status, 'failed'),
        ),
      );
    const held = moves.reduce((n, m) => n + BigInt(m.shareDeltaRaw ?? '0'), 0n);
    if (held > 0n || moves.some((m) => m.status === 'pending'))
      throw new ConflictException({
        code: 'JAR_SHARES',
        message: 'This holds the money in your jars. Take it out of the jar.',
      });
  }
}

@Module({ providers: [JarSharesService], exports: [JarSharesService] })
export class JarSharesModule {}
