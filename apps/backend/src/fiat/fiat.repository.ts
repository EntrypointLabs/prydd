import { Injectable } from '@nestjs/common';
import { and, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import { createId } from '@paralleldrive/cuid2';
import { DbService } from '../db/db.service';
import {
  fiatNamedAccountEntries,
  fiatNamedAccounts,
  fiatQuotes,
  fiatOrders,
  fiatOrderEvents,
  squadsAccounts,
} from '../db/schema';
import type { FiatOrder, FiatQuote, StoredFiatOrder } from './fiat.types';
import { FiatError } from './fiat.errors';

export const FIAT_STORE = Symbol('FIAT_STORE');
export interface FiatStore {
  saveQuote(userId: string, quote: FiatQuote): Promise<void>;
  quote(userId: string, id: string): Promise<FiatQuote | null>;
  order(userId: string, id: string): Promise<StoredFiatOrder | null>;
  byKey(userId: string, key: string): Promise<StoredFiatOrder | null>;
  list(userId: string): Promise<FiatOrder[]>;
  /** Every order created at or after `since`, for the rolling allowance. */
  since(userId: string, since: Date): Promise<FiatOrder[]>;
  /**
   * Naira paid into the Consumer's own account since then that PAJ turned, or
   * is turning, into dollars by itself. No order of ours records it.
   */
  autoConvertedMinor(userId: string, since: Date): Promise<bigint>;
  byProviderReference(
    provider: string,
    reference: string,
  ): Promise<StoredFiatOrder | null>;
  /** Any owner's order, for callbacks that prove themselves another way. */
  byId(orderId: string): Promise<StoredFiatOrder | null>;
  /**
   * Orders whose outcome a provider may still change. An unfinished order is
   * returned however old it is. One that is unpaid or expired, or a returned
   * send whose refund transfer is unknown, only while it was created since
   * `depositsSince` or `sendsSince`.
   */
  open(depositsSince: Date, sendsSince: Date): Promise<StoredFiatOrder[]>;
  /** Runs `fn` unless any server is already running it; false when skipped. */
  recheckOnce(fn: () => Promise<void>): Promise<boolean>;
  create(row: StoredFiatOrder): Promise<boolean>;
  save(row: StoredFiatOrder): Promise<void>;
  vault(userId: string): Promise<string | null>;
  event(
    userId: string,
    orderId: string,
    key: string,
    hash: string,
    reduce: (order: FiatOrder) => FiatOrder,
  ): Promise<FiatOrder>;
}

@Injectable()
export class PgFiatStore implements FiatStore {
  constructor(private readonly db: DbService) {}
  async saveQuote(userId: string, quote: FiatQuote) {
    await this.db.client
      .insert(fiatQuotes)
      .values({ id: quote.id, userId, payload: quote });
  }
  async quote(userId: string, id: string) {
    const [row] = await this.db.client
      .select()
      .from(fiatQuotes)
      .where(and(eq(fiatQuotes.id, id), eq(fiatQuotes.userId, userId)));
    return row?.payload ?? null;
  }
  private unpack(row: typeof fiatOrders.$inferSelect): StoredFiatOrder {
    return {
      userId: row.userId,
      idempotencyKey: row.idempotencyKey,
      requestHash: row.requestHash,
      providerReference: row.providerReference,
      order: row.payload,
    };
  }
  async order(userId: string, id: string) {
    const [row] = await this.db.client
      .select()
      .from(fiatOrders)
      .where(and(eq(fiatOrders.id, id), eq(fiatOrders.userId, userId)));
    return row ? this.unpack(row) : null;
  }
  async byKey(userId: string, key: string) {
    const [row] = await this.db.client
      .select()
      .from(fiatOrders)
      .where(
        and(eq(fiatOrders.idempotencyKey, key), eq(fiatOrders.userId, userId)),
      );
    return row ? this.unpack(row) : null;
  }
  async list(userId: string) {
    return (
      await this.db.client
        .select()
        .from(fiatOrders)
        .where(eq(fiatOrders.userId, userId))
        .orderBy(desc(fiatOrders.createdAt))
        .limit(30)
    ).map((r) => r.payload);
  }
  async since(userId: string, since: Date) {
    return (
      await this.db.client
        .select({ payload: fiatOrders.payload })
        .from(fiatOrders)
        .where(
          and(eq(fiatOrders.userId, userId), gte(fiatOrders.createdAt, since)),
        )
    ).map((r) => r.payload);
  }
  async autoConvertedMinor(userId: string, since: Date) {
    const entries = fiatNamedAccountEntries;
    const [row] = await this.db.client
      .select({
        minor: sql<string>`coalesce(sum(${entries.amountMinor}), 0)`,
      })
      .from(entries)
      .innerJoin(fiatNamedAccounts, eq(fiatNamedAccounts.id, entries.accountId))
      .where(
        and(
          eq(fiatNamedAccounts.userId, userId),
          eq(entries.direction, 'credit'),
          inArray(entries.status, ['pending', 'successful']),
          inArray(entries.autoConvertStatus, [
            'pending',
            'processing',
            'completed',
          ]),
          gte(entries.occurredAt, since),
        ),
      );
    return BigInt(row.minor);
  }
  async byProviderReference(provider: string, reference: string) {
    const [row] = await this.db.client
      .select()
      .from(fiatOrders)
      .where(
        and(
          eq(fiatOrders.providerReference, reference),
          sql`${fiatOrders.payload}->'route'->>'provider' = ${provider}`,
        ),
      );
    return row ? this.unpack(row) : null;
  }
  async byId(orderId: string) {
    const [row] = await this.db.client
      .select()
      .from(fiatOrders)
      .where(eq(fiatOrders.id, orderId));
    return row ? this.unpack(row) : null;
  }
  async open(depositsSince: Date, sendsSince: Date) {
    const status = sql`${fiatOrders.payload}->>'status'`;
    const isSend = sql`${fiatOrders.payload}->'route'->>'direction' = 'send'`;
    const rows = await this.db.client
      .select()
      .from(fiatOrders)
      .where(
        and(
          sql`coalesce((${fiatOrders.payload}->>'simulation')::boolean, false) = false`,
          or(
            sql`${status} in ('creating', 'processing', 'needs_attention', 'return_pending')`,
            and(
              sql`${status} in ('awaiting_payment', 'expired')`,
              or(
                gte(fiatOrders.createdAt, depositsSince),
                and(isSend, gte(fiatOrders.createdAt, sendsSince)),
              ),
            ),
            and(
              sql`${status} = 'returned'`,
              isSend,
              sql`${fiatOrders.payload}->>'refundSignature' is null`,
              gte(fiatOrders.createdAt, sendsSince),
            ),
          ),
        ),
      )
      .orderBy(desc(fiatOrders.createdAt));
    return rows.map((row) => this.unpack(row));
  }
  recheckOnce(fn: () => Promise<void>) {
    return this.db.tryAdvisoryLock('fiat:recheck', fn);
  }
  async create(row: StoredFiatOrder) {
    const inserted = await this.db.client
      .insert(fiatOrders)
      .values({
        id: row.order.id,
        userId: row.userId,
        quoteId: row.order.quote.id,
        idempotencyKey: row.idempotencyKey,
        requestHash: row.requestHash,
        providerReference: row.providerReference,
        payload: row.order,
      })
      .onConflictDoNothing()
      .returning({ id: fiatOrders.id });
    return inserted.length > 0;
  }
  async save(row: StoredFiatOrder) {
    await this.db.client
      .update(fiatOrders)
      .set({ payload: row.order, providerReference: row.providerReference })
      .where(
        and(
          eq(fiatOrders.id, row.order.id),
          eq(fiatOrders.userId, row.userId),
          sql`${fiatOrders.payload}->>'status' = 'creating'`,
        ),
      );
  }
  async vault(userId: string) {
    const [row] = await this.db.client
      .select({ vault: squadsAccounts.vaultAddress })
      .from(squadsAccounts)
      .where(eq(squadsAccounts.userId, userId));
    return row?.vault ?? null;
  }
  async event(
    userId: string,
    orderId: string,
    key: string,
    hash: string,
    reduce: (order: FiatOrder) => FiatOrder,
  ) {
    return this.db.client.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(fiatOrders)
        .where(and(eq(fiatOrders.id, orderId), eq(fiatOrders.userId, userId)))
        .for('update');
      if (!row) throw new FiatError('ORDER_NOT_FOUND', 'Order not found.', 404);
      const [prior] = await tx
        .select()
        .from(fiatOrderEvents)
        .where(
          and(
            eq(fiatOrderEvents.orderId, orderId),
            eq(fiatOrderEvents.eventKey, key),
          ),
        );
      if (prior) {
        if (prior.requestHash !== hash)
          throw new FiatError(
            'IDEMPOTENCY_CONFLICT',
            'This request key was already used for a different update.',
            409,
          );
        return row.payload;
      }
      const order = reduce(row.payload);
      await tx
        .insert(fiatOrderEvents)
        .values({ id: createId(), orderId, eventKey: key, requestHash: hash });
      await tx
        .update(fiatOrders)
        .set({ payload: order })
        .where(eq(fiatOrders.id, orderId));
      return order;
    });
  }
}
