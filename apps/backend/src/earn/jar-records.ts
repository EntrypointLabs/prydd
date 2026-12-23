import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { earnOperations, jars } from '../db/schema';
import { jarHoldings, type JarArt, type JarMove } from './jars';

export const JAR_RECORDS = Symbol('JarRecords');

export interface Jar {
  id: string;
  userId: string;
  name: string;
  art: JarArt;
  targetMinor: string | null;
  keepUntil: string | null;
  provider: 'kamino' | 'jupiter';
  mint: string;
  createdAt: Date;
  closedAt: Date | null;
}

export interface JarMoveRow extends JarMove {
  jarId: string;
  signature: string;
  penaltyRaw: string | null;
}

export interface NewJar {
  name: string;
  art: JarArt;
  targetMinor: string | null;
  keepUntil: string | null;
  provider: 'kamino' | 'jupiter';
  mint: string;
}

export interface JarRecords {
  open(userId: string): Promise<Jar[]>;
  find(userId: string, jarId: string): Promise<Jar | null>;
  create(userId: string, jar: NewJar): Promise<Jar>;
  update(
    userId: string,
    jarId: string,
    change: Partial<Pick<Jar, 'name' | 'art' | 'targetMinor' | 'keepUntil'>>,
  ): Promise<Jar | null>;
  /** False, and nothing changes, while it holds money or a move is in flight. */
  close(userId: string, jarId: string): Promise<boolean>;
  /** Every Earn move that touched one of these Jars, oldest first. */
  moves(userId: string, jarIds: string[]): Promise<JarMoveRow[]>;
  /** Every Earn move that touched any of the Consumer's Jars, open or closed. */
  allMoves(userId: string): Promise<JarMoveRow[]>;
}

type OperationRow = typeof earnOperations.$inferSelect;

function toMove(row: OperationRow): JarMoveRow {
  const quote = row.quote ?? {};
  return {
    jarId: row.jarId!,
    signature: row.signature,
    action: row.action,
    status: row.status,
    cashDeltaRaw: row.cashDeltaRaw,
    shareDeltaRaw: row.shareDeltaRaw,
    inputAmountRaw:
      typeof quote.inputAmountRaw === 'string' ? quote.inputAmountRaw : null,
    penaltyRaw: typeof quote.penaltyRaw === 'string' ? quote.penaltyRaw : null,
    confirmedAt: row.confirmedAt,
    slot: row.slot,
    createdAt: row.createdAt,
  };
}

@Injectable()
export class DrizzleJarRecords implements JarRecords {
  constructor(private readonly db: DbService) {}

  async open(userId: string) {
    return (await this.db.client
      .select()
      .from(jars)
      .where(and(eq(jars.userId, userId), isNull(jars.closedAt)))
      .orderBy(asc(jars.createdAt))) as Jar[];
  }

  async find(userId: string, jarId: string) {
    const [row] = await this.db.client
      .select()
      .from(jars)
      .where(and(eq(jars.id, jarId), eq(jars.userId, userId)))
      .limit(1);
    return (row as Jar | undefined) ?? null;
  }

  async create(userId: string, jar: NewJar) {
    const [row] = await this.db.client
      .insert(jars)
      .values({ ...jar, userId })
      .returning();
    return row as Jar;
  }

  async update(
    userId: string,
    jarId: string,
    change: Partial<Pick<Jar, 'name' | 'art' | 'targetMinor' | 'keepUntil'>>,
  ) {
    const [row] = await this.db.client
      .update(jars)
      .set(change)
      .where(
        and(eq(jars.id, jarId), eq(jars.userId, userId), isNull(jars.closedAt)),
      )
      .returning();
    return (row as Jar | undefined) ?? null;
  }

  async close(userId: string, jarId: string) {
    return this.db.client.transaction(async (tx) => {
      // The lock a deposit's record takes too, so one of them sees the other.
      await tx
        .select({ id: jars.id })
        .from(jars)
        .where(and(eq(jars.id, jarId), eq(jars.userId, userId)))
        .for('update');
      const rows = await tx
        .select()
        .from(earnOperations)
        .where(eq(earnOperations.jarId, jarId));
      const moves = rows.map(toMove);
      if (
        moves.some((m) => m.status === 'pending') ||
        jarHoldings(moves).shares > 0n
      )
        return false;
      await tx
        .update(jars)
        .set({ closedAt: new Date() })
        .where(
          and(
            eq(jars.id, jarId),
            eq(jars.userId, userId),
            isNull(jars.closedAt),
          ),
        );
      return true;
    });
  }

  async moves(userId: string, jarIds: string[]) {
    if (!jarIds.length) return [];
    const rows = await this.db.client
      .select()
      .from(earnOperations)
      .where(
        and(
          eq(earnOperations.userId, userId),
          inArray(earnOperations.jarId, jarIds),
        ),
      )
      .orderBy(asc(earnOperations.createdAt));
    return rows.map(toMove);
  }

  async allMoves(userId: string) {
    const rows = await this.db.client
      .select()
      .from(earnOperations)
      .where(
        and(eq(earnOperations.userId, userId), isNotNull(earnOperations.jarId)),
      )
      .orderBy(asc(earnOperations.createdAt));
    return rows.map(toMove);
  }
}
