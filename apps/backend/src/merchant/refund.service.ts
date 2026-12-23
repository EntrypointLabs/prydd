import { Injectable, Logger, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import {
  paymentIntents,
  payments,
  refunds,
  settlementAccounts,
} from '../db/schema';
import { findVaultAddress } from '../capability/vault-address';
import { SettlementRouter } from '../settlement/settlement-router';
import { RefundNotSupportedError } from '../settlement/settlement.errors';
import { IdempotencyService } from './idempotency.service';
import { ServerAnalytics } from '../analytics/server-analytics.service';
import { bucketUsdcRaw, reasonCode } from '../analytics/redact';
import {
  IdempotencyKeyRequiredError,
  IdempotencyKeyReuseError,
  PaymentNotRefundableError,
  RefundAmountExceedsRefundableError,
  RefundNotFoundError,
  RefundUnconfirmedError,
} from './merchant.errors';
import type { RefundObject } from './refund.dtos';

/** Postgres unique-violation SQLSTATE, surfaced by node-postgres. */
function pgErrorCode(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code ?? e?.cause?.code;
}

/**
 * Well past a blockhash's life, so a transaction the chain still has no record
 * of by then can never land.
 */
const UNSEEN_IS_DEAD_AFTER_MS = 5 * 60_000;

export interface RefundParams {
  paymentId: string;
  amountUsdcRaw?: string;
  reason?: string;
  idempotencyKey: string;
}

/**
 * Ops-initiated, partial-capable refunds. A succeeded Payment is reversed
 * through SettlementProvider.reverse() at the provider's live rate
 * at refund time (never the pinned checkout quote). The durable refunds row is
 * written BEFORE the provider call (crash-safe), and the whole write is
 * idempotent by Idempotency-Key so a retry never double-reverses. The key is
 * mandatory and the remainder check runs under a per-payment advisory lock,
 * so two distinct requests for the same payment are decided one after the
 * other rather than both reading the same remainder. The naira/Blockradar
 * reverse path is capability-gated (REFUND_NOT_SUPPORTED) while
 * BLOCKRADAR_REFUND_SUPPORTED is off; the direct-USDC path works for an
 * authority-owned endpoint, and a Merchant-owned one needs a manual refund.
 *
 * The signature is saved before broadcast. From then on a refund is only
 * `failed` when the chain says so, because an error from the broadcast does
 * not prove nothing was sent.
 */
@Injectable()
export class RefundService {
  private readonly logger = new Logger(RefundService.name);

  constructor(
    private readonly db: DbService,
    private readonly router: SettlementRouter,
    private readonly idempotency: IdempotencyService,
    @Optional() private readonly analytics?: ServerAnalytics,
  ) {}

  /** Reached only by the request that inserted the refund row, so once per refund. */
  private report(
    payment: typeof payments.$inferSelect,
    requested: bigint,
    provider: string,
    failure?: unknown,
  ) {
    this.analytics?.capture(
      failure === undefined ? 'server_refund_issued' : 'server_refund_failed',
      { merchantId: payment.merchantId },
      {
        merchant_id: payment.merchantId,
        payment_id: payment.id,
        amount_bucket: bucketUsdcRaw(requested),
        provider,
        ...(failure === undefined ? {} : { reason: reasonCode(failure) }),
      },
    );
  }

  async refund(params: RefundParams): Promise<RefundObject> {
    if (!params.idempotencyKey) {
      throw new IdempotencyKeyRequiredError(
        'refunds require an Idempotency-Key header',
      );
    }
    const [payment] = await this.db.client
      .select()
      .from(payments)
      .where(eq(payments.id, params.paymentId))
      .limit(1);
    if (!payment) {
      throw new RefundNotFoundError(`payment ${params.paymentId} not found`);
    }

    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          paymentId: params.paymentId,
          amountUsdcRaw: params.amountUsdcRaw ?? null,
          reason: params.reason ?? null,
        }),
      )
      .digest('hex');

    const result = await this.db.withAdvisoryLock(
      `refund:payment:${payment.id}`,
      () =>
        this.idempotency.run<RefundObject>(
          payment.merchantId,
          params.idempotencyKey,
          requestHash,
          () => this.execute(payment, params),
        ),
    );
    return result.body;
  }

  private async execute(
    payment: typeof payments.$inferSelect,
    params: RefundParams,
  ): Promise<{ status: number; body: RefundObject }> {
    const [intent] = await this.db.client
      .select({
        status: paymentIntents.status,
        mode: paymentIntents.mode,
        executionCluster: paymentIntents.executionCluster,
      })
      .from(paymentIntents)
      .where(eq(paymentIntents.id, payment.intentId))
      .limit(1);
    if (!intent || intent.status !== 'succeeded') {
      throw new PaymentNotRefundableError(
        `payment ${payment.id} is not settlement-confirmed`,
      );
    }

    const prior = await this.db.client
      .select()
      .from(refunds)
      .where(eq(refunds.paymentId, payment.id));
    for (const row of prior) await this.settleUnconfirmed(payment, row);

    // Only reached when the first attempt under this key never answered.
    const replay = prior.find(
      (r) => r.idempotencyKey === params.idempotencyKey,
    );
    if (replay) return this.replayed(replay, params);

    // Even with money left to refund: a new request may be the unconfirmed one
    // sent again under a fresh key.
    if (prior.some((r) => r.status === 'pending' && r.providerReference)) {
      throw new RefundUnconfirmedError(
        `payment ${payment.id} has an unconfirmed refund; try again in a few minutes`,
      );
    }

    // Refundable remainder: settled amount minus non-failed refunds (BigInt).
    const refunded = prior
      .filter((r) => r.status !== 'failed')
      .reduce((sum, r) => sum + BigInt(r.amountUsdcRaw), 0n);
    const remainder = BigInt(payment.usdcSettlementRaw) - refunded;
    const requested = params.amountUsdcRaw
      ? BigInt(params.amountUsdcRaw)
      : remainder;
    if (requested <= 0n || requested > remainder) {
      throw new RefundAmountExceedsRefundableError(
        `refund amount ${requested} exceeds refundable remainder ${remainder}`,
      );
    }

    // A test-mode Payment was never settled on any chain, so its refund is
    // simulated the same way: a durable refunds row under a `test_` reference,
    // with no provider, no vault and no signer involved.
    if (intent.mode === 'test') {
      const inserted = await this.insertRefundRow(payment, requested, params);
      if ('existing' in inserted) {
        return { status: 200, body: this.toRefundObject(inserted.existing) };
      }
      const reference = `test_${inserted.row.id}`;
      await this.db.client
        .update(refunds)
        .set({
          status: 'succeeded',
          providerReference: reference,
          updatedAt: new Date(),
        })
        .where(eq(refunds.id, inserted.row.id));
      this.logger.log(
        `refund.reverse refund_id=${inserted.row.id} payment_id=${payment.id} amount_raw=${requested} simulated=true`,
      );
      this.report(payment, requested, 'test');
      return {
        status: 200,
        body: this.toRefundObject({
          ...inserted.row,
          status: 'succeeded',
          providerReference: reference,
        }),
      };
    }

    const [account] = await this.db.client
      .select()
      .from(settlementAccounts)
      .where(
        and(
          eq(settlementAccounts.merchantId, payment.merchantId),
          intent.executionCluster === null
            ? isNull(settlementAccounts.executionCluster)
            : eq(settlementAccounts.executionCluster, intent.executionCluster),
        ),
      )
      .limit(1);
    if (!account || !account.address || !account.provider) {
      throw new RefundNotSupportedError(
        `merchant ${payment.merchantId} has no provisioned settlement endpoint`,
      );
    }

    const provider = this.router.forProvider(account.provider);
    if (!provider.capabilities.refundSupport) {
      throw new RefundNotSupportedError(
        `settlement provider does not advertise reverse support yet`,
      );
    }
    if (
      account.provider === 'direct_usdc' &&
      account.authorityAddress == null
    ) {
      throw new RefundNotSupportedError(
        'Merchant-owned USDC settlement endpoints require a manual refund',
      );
    }

    // The money goes back where it came from: the Consumer's vault, never the
    // signer that spent it.
    const vaultAddress = await findVaultAddress(this.db, payment.consumerId);
    if (!vaultAddress) {
      throw new RefundNotSupportedError(
        `no Consumer Account for payment ${payment.id}`,
      );
    }

    const inserted = await this.insertRefundRow(payment, requested, params);
    if ('existing' in inserted) {
      return { status: 200, body: this.toRefundObject(inserted.existing) };
    }
    const refundRow = inserted.row;

    let signed: string | undefined;
    try {
      const { signature } = await provider.reverse({
        endpointAddress: account.address,
        consumerAddress: vaultAddress,
        amountRaw: requested.toString(),
        paymentId: payment.id,
        onSigned: async (signature) => {
          await this.db.client
            .update(refunds)
            .set({ providerReference: signature, updatedAt: new Date() })
            .where(eq(refunds.id, refundRow.id));
          signed = signature;
        },
      });
      await this.db.client
        .update(refunds)
        .set({
          status: 'succeeded',
          providerReference: signature,
          updatedAt: new Date(),
        })
        .where(eq(refunds.id, refundRow.id));

      this.logger.log(
        `refund.reverse refund_id=${refundRow.id} payment_id=${payment.id} amount_raw=${requested} signature=${signature}`,
      );
      this.report(payment, requested, account.provider);

      return {
        status: 200,
        body: {
          id: refundRow.id,
          object: 'refund',
          payment_id: payment.id,
          status: 'succeeded',
          amount_usdc_raw: requested.toString(),
          provider_reference: signature,
          created: Math.floor(refundRow.createdAt.getTime() / 1000),
        },
      };
    } catch (err) {
      if (signed) {
        this.logger.warn(
          `refund.unconfirmed refund_id=${refundRow.id} payment_id=${payment.id} signature=${signed}`,
          err,
        );
        throw new RefundUnconfirmedError(
          `refund ${refundRow.id} was signed but is not confirmed; retry with the same Idempotency-Key`,
        );
      }
      await this.db.client
        .update(refunds)
        .set({ status: 'failed', updatedAt: new Date() })
        .where(eq(refunds.id, refundRow.id));
      this.report(payment, requested, account.provider, err);
      throw err;
    }
  }

  private async settleUnconfirmed(
    payment: typeof payments.$inferSelect,
    row: typeof refunds.$inferSelect,
  ): Promise<void> {
    if (row.status !== 'pending' || !row.providerReference) return;
    // Only direct-USDC reports a signature before it broadcasts.
    const provider = this.router.forProvider('direct_usdc');
    const chain = await provider.reversalStatus?.(row.providerReference);
    const expired =
      Date.now() - row.updatedAt.getTime() > UNSEEN_IS_DEAD_AFTER_MS;
    const status =
      chain === 'confirmed'
        ? 'succeeded'
        : chain === 'failed' || (chain === 'unseen' && expired)
          ? 'failed'
          : undefined;
    if (!status) return;

    await this.db.client
      .update(refunds)
      .set({ status, updatedAt: new Date() })
      .where(eq(refunds.id, row.id));
    row.status = status;
    this.logger.log(
      `refund.settled refund_id=${row.id} payment_id=${payment.id} status=${status}`,
    );
    this.report(
      payment,
      BigInt(row.amountUsdcRaw),
      'direct_usdc',
      status === 'failed' ? new Error('refund never landed') : undefined,
    );
  }

  private replayed(
    row: typeof refunds.$inferSelect,
    params: RefundParams,
  ): { status: number; body: RefundObject } {
    if (
      (params.reason ?? null) !== (row.reason ?? null) ||
      (params.amountUsdcRaw !== undefined &&
        params.amountUsdcRaw !== row.amountUsdcRaw)
    ) {
      throw new IdempotencyKeyReuseError(
        'idempotency key reused with a different request body',
      );
    }
    if (row.status === 'pending' && row.providerReference) {
      throw new RefundUnconfirmedError(
        `refund ${row.id} is not confirmed yet; try again in a few minutes`,
      );
    }
    return { status: 200, body: this.toRefundObject(row) };
  }

  /**
   * Durable record first, then the reverse (crash-safe). The insert is also
   * the last concurrency guard: the (merchant, idempotency_key) unique index
   * means a duplicate refund request loses here (23505) BEFORE it can reverse
   * funds a second time, and gets the winner's record instead.
   */
  private async insertRefundRow(
    payment: typeof payments.$inferSelect,
    requested: bigint,
    params: RefundParams,
  ): Promise<
    | { row: typeof refunds.$inferSelect }
    | { existing: typeof refunds.$inferSelect }
  > {
    try {
      const [row] = await this.db.client
        .insert(refunds)
        .values({
          paymentId: payment.id,
          merchantId: payment.merchantId,
          status: 'pending',
          amountUsdcRaw: requested.toString(),
          reason: params.reason ?? null,
          idempotencyKey: params.idempotencyKey,
        })
        .returning();
      return { row };
    } catch (err) {
      if (pgErrorCode(err) === '23505') {
        const [existing] = await this.db.client
          .select()
          .from(refunds)
          .where(
            and(
              eq(refunds.merchantId, payment.merchantId),
              eq(refunds.idempotencyKey, params.idempotencyKey),
            ),
          )
          .limit(1);
        if (existing && existing.paymentId !== payment.id) {
          throw new IdempotencyKeyReuseError(
            'idempotency key already used for another payment',
          );
        }
        if (existing) return { existing };
      }
      throw err;
    }
  }

  private toRefundObject(row: typeof refunds.$inferSelect): RefundObject {
    return {
      id: row.id,
      object: 'refund',
      payment_id: row.paymentId,
      status: row.status,
      amount_usdc_raw: row.amountUsdcRaw,
      provider_reference: row.providerReference,
      created: Math.floor(row.createdAt.getTime() / 1000),
    };
  }
}
