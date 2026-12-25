import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const DEFAULT_TIMEOUT_MS = 10_000;
/** Registration confirms the account with the bank and assigns an address. */
const REGISTRATION_TIMEOUT_MS = 30_000;
const SIGNATURE_VERSION = 'v1=';

// Units of NGN per one USD. Bounds catch a reciprocal or a unit slip.
const Rate = z
  .number()
  .refine((value) => Number.isFinite(value) && value >= 10 && value <= 100000);

const RatesSchema = z.object({
  onRampRate: z.object({ rate: Rate, createdAt: z.string() }),
  offRampRate: z.object({ rate: Rate, createdAt: z.string() }),
});

const BankAccountSchema = z.object({
  id: z.string().min(1),
  accountName: z.string().min(1),
  accountNumber: z.string().min(1),
  bank: z.string(),
  address: z.string().min(32),
});

const BanksSchema = z.array(
  z.object({ code: z.string().min(1), name: z.string().min(1) }),
);

// PAJ sends amounts as JSON numbers. They are converted to integer minor
// units at the adapter, never added or multiplied as floats.
const Amount = z.number().finite().nonnegative();

const TransactionSchema = z.object({
  id: z.string().min(1),
  address: z.string().optional().nullable(),
  signature: z.string().optional().nullable(),
  amount: Amount.optional().nullable(),
  usdcAmount: Amount.optional().nullable(),
  fiatAmount: Amount.optional().nullable(),
  rate: Amount.optional().nullable(),
  status: z.string().min(1),
  createdAt: z.string().optional().nullable(),
  accountNumber: z.string().optional().nullable(),
  accountName: z.string().optional().nullable(),
  bank: z.string().optional().nullable(),
  fee: Amount.optional().nullable(),
});

const KycStatus = z.enum(['OTP_SENT', 'VERIFIED', 'IN_REVIEW', 'DECLINED']);
const DeclineCode = z.enum([
  'ID_NOT_VERIFIED',
  'ATTEMPTS_EXCEEDED',
  'ALREADY_LINKED',
]);

const KycSessionSchema = z.object({
  sessionId: z.string().optional(),
  status: KycStatus,
  externalUserId: z.string().min(1),
  tier: z.number().optional(),
  declineCode: DeclineCode.optional(),
  expiresAt: z.string().optional(),
  maskedPhone: z.string().optional(),
});

const KycCustomerSchema = z.object({
  externalUserId: z.string().min(1),
  status: KycStatus,
  tier: z.number().optional(),
  declineCode: DeclineCode.optional(),
});

const ConversionSchema = z.object({
  enabled: z.boolean(),
  chain: z.string().optional().nullable(),
  mint: z.string().optional().nullable(),
  recipient: z.string().optional().nullable(),
});

const VirtualAccountSchema = z.object({
  externalUserId: z.string().min(1),
  accountNumber: z.string().min(1),
  accountName: z.string().min(1),
  bankName: z.string().optional().nullable(),
  currency: z.literal('NGN'),
  status: z.enum(['ENABLED', 'DISABLED']),
  balance: Amount,
  availableBalance: Amount,
  withdrawalFee: Amount.optional().nullable(),
  conversion: ConversionSchema.optional().nullable(),
  createdAt: z.string(),
});

const VirtualAccountTransactionSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['CREDIT', 'DEBIT']),
  status: z.enum(['PENDING', 'SUCCESSFUL', 'FAILED', 'REVERSED']),
  amount: Amount,
  fee: Amount,
  currency: z.literal('NGN'),
  counterparty: z
    .object({
      accountName: z.string().optional().nullable(),
      bankName: z.string().optional().nullable(),
    })
    .optional()
    .nullable(),
  conversionStatus: z
    .enum(['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED'])
    .optional()
    .nullable(),
  conversionReason: z.string().optional().nullable(),
  onrampOrderId: z.string().optional().nullable(),
  time: z.string().min(1),
});

const VirtualAccountTransactionsSchema = z.object({
  data: z.array(VirtualAccountTransactionSchema),
  total: z.number(),
  page: z.number(),
  size: z.number(),
});

export type PajBank = z.infer<typeof BanksSchema>[number];
export type PajRates = z.infer<typeof RatesSchema>;
export type PajBankAccount = z.infer<typeof BankAccountSchema>;
export type PajTransaction = z.infer<typeof TransactionSchema>;
export type PajKycSession = z.infer<typeof KycSessionSchema>;
export type PajKycCustomer = z.infer<typeof KycCustomerSchema>;
export type PajVirtualAccount = z.infer<typeof VirtualAccountSchema>;
export type PajVirtualAccountTransaction = z.infer<
  typeof VirtualAccountTransactionSchema
>;
export type PajVirtualAccountTransactions = z.infer<
  typeof VirtualAccountTransactionsSchema
>;

const SOLANA_USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

/** What PAJ turns a virtual account's deposits into, and where it sends them. */
export type PajConversion =
  | { enabled: false }
  | { enabled: true; chain: 'SOLANA'; mint: string; recipient: string };

export function usdcConversion(recipient: string): PajConversion {
  return {
    enabled: true,
    chain: 'SOLANA',
    mint: SOLANA_USDC_MINT,
    recipient,
  };
}

interface RampCommon {
  /** Whole naira, or omitted when `amount` names the token side instead. */
  fiatAmount?: number;
  /** USDC, as a decimal number of whole tokens. */
  amount?: number;
  webhookURL?: string;
  /** Sent only for a Consumer PAJ has verified; PAJ refuses it otherwise. */
  externalUserId?: string;
}

export class PajRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'PajRequestError';
  }
}

/** A 4xx other than these says the same thing however often it is asked. */
const RETRYABLE_STATUSES = new Set([408, 409, 425, 429]);

export function isPajRefusal(error: unknown): error is PajRequestError {
  return (
    error instanceof PajRequestError &&
    error.status >= 400 &&
    error.status < 500 &&
    !RETRYABLE_STATUSES.has(error.status)
  );
}

/**
 * The only code that talks to PAJ. Every request carries the business API
 * key, so this never runs in a client.
 */
@Injectable()
export class PajClient {
  constructor(private readonly config: ConfigService) {}

  async getRates(timeoutMs = DEFAULT_TIMEOUT_MS): Promise<PajRates> {
    return RatesSchema.parse(
      await this.request('/pub/v2/rate?currency=NGN', { timeoutMs }),
    );
  }

  async getBanks(): Promise<PajBank[]> {
    return BanksSchema.parse(
      await this.request('/pub/v2/bank?country=NG', {
        timeoutMs: DEFAULT_TIMEOUT_MS,
      }),
    );
  }

  /**
   * Idempotent per bank account: registering one PAJ already knows returns
   * the existing record, so a retry after a timeout is safe.
   */
  async registerBankAccount(input: {
    bankCode: string;
    accountNumber: string;
  }): Promise<PajBankAccount> {
    return BankAccountSchema.parse(
      await this.request('/pub/v2/bank-account', {
        method: 'POST',
        body: input,
        timeoutMs: REGISTRATION_TIMEOUT_MS,
      }),
    );
  }

  /**
   * Not idempotent: PAJ takes no request key, so a timeout may have opened an
   * order anyway. Callers treat any non-4xx failure as uncertain and never
   * resubmit it.
   */
  async createOnramp(
    input: RampCommon & { recipient: string; mint?: string },
  ): Promise<PajTransaction> {
    return TransactionSchema.parse(
      await this.request('/pub/v2/onramp', {
        method: 'POST',
        body: {
          currency: 'NGN',
          chain: 'SOLANA',
          mint: input.mint ?? SOLANA_USDC_MINT,
          recipient: input.recipient,
          ...rampAmounts(input),
        },
        timeoutMs: REGISTRATION_TIMEOUT_MS,
      }),
    );
  }

  /** Same uncertainty rule as createOnramp. */
  async createOfframp(
    input: RampCommon & {
      bankCode: string;
      accountNumber: string;
      mint?: string;
      /** Text on the recipient's bank statement. */
      narration?: string;
      /** Echoed back on reads and webhooks; PAJ does not dedupe on it. */
      referenceId?: string;
    },
  ): Promise<PajTransaction> {
    return TransactionSchema.parse(
      await this.request('/pub/v2/offramp', {
        method: 'POST',
        body: {
          currency: 'NGN',
          chain: 'SOLANA',
          mint: input.mint ?? SOLANA_USDC_MINT,
          bankCode: input.bankCode,
          accountNumber: input.accountNumber,
          ...(input.narration ? { narration: input.narration } : {}),
          ...(input.referenceId ? { referenceId: input.referenceId } : {}),
          ...rampAmounts(input),
        },
        timeoutMs: REGISTRATION_TIMEOUT_MS,
      }),
    );
  }

  /** Null when PAJ has no such order, which includes one deleted after 72h. */
  async getTransaction(id: string): Promise<PajTransaction | null> {
    try {
      return TransactionSchema.parse(
        await this.request(`/pub/v2/transaction/${encodeURIComponent(id)}`, {
          timeoutMs: DEFAULT_TIMEOUT_MS,
        }),
      );
    } catch (error) {
      if (error instanceof PajRequestError && error.status === 404) return null;
      throw error;
    }
  }

  /** The BVN goes straight through; it is never stored or logged here. */
  async createKycSession(input: {
    externalUserId: string;
    bvn: string;
  }): Promise<PajKycSession> {
    return KycSessionSchema.parse(
      await this.request('/pub/v2/kyc/sessions', {
        method: 'POST',
        body: {
          externalUserId: input.externalUserId,
          idNumber: input.bvn,
          idType: 'BVN',
          country: 'NG',
        },
        timeoutMs: REGISTRATION_TIMEOUT_MS,
      }),
    );
  }

  async verifyKycOtp(sessionId: string, otp: string): Promise<PajKycSession> {
    return KycSessionSchema.parse(
      await this.request(
        `/pub/v2/kyc/sessions/${encodeURIComponent(sessionId)}/verify-otp`,
        { method: 'POST', body: { otp }, timeoutMs: DEFAULT_TIMEOUT_MS },
      ),
    );
  }

  async resendKycOtp(sessionId: string): Promise<PajKycSession> {
    return KycSessionSchema.parse(
      await this.request(
        `/pub/v2/kyc/sessions/${encodeURIComponent(sessionId)}/resend-otp`,
        { method: 'POST', body: {}, timeoutMs: DEFAULT_TIMEOUT_MS },
      ),
    );
  }

  async getKycCustomer(externalUserId: string): Promise<PajKycCustomer> {
    return KycCustomerSchema.parse(
      await this.request(
        `/pub/v2/customers/${encodeURIComponent(externalUserId)}`,
        { timeoutMs: DEFAULT_TIMEOUT_MS },
      ),
    );
  }

  /**
   * Opens the customer's one naira account, or returns it if it is already
   * open, in which case PAJ ignores `conversion`. A 409 means an earlier
   * request is still opening it.
   */
  async openVirtualAccount(
    externalUserId: string,
    conversion?: PajConversion,
  ): Promise<PajVirtualAccount> {
    return VirtualAccountSchema.parse(
      await this.request(virtualAccountPath(externalUserId), {
        method: 'POST',
        body: conversion ? { conversion } : {},
        timeoutMs: REGISTRATION_TIMEOUT_MS,
      }),
    );
  }

  /** Applies to deposits from then on; naira already held stays naira. */
  async setVirtualAccountConversion(
    externalUserId: string,
    conversion: PajConversion,
  ): Promise<void> {
    await this.request(virtualAccountPath(externalUserId), {
      method: 'PUT',
      body: { conversion },
      timeoutMs: DEFAULT_TIMEOUT_MS,
    });
  }

  /**
   * Pays a bank account from the customer's naira; PAJ takes its fee on top.
   * Repeating an `idempotencyKey` returns the first withdrawal, so a retry
   * after a timeout never pays twice.
   */
  async withdrawFromVirtualAccount(
    externalUserId: string,
    input: {
      amount: number;
      bankCode: string;
      accountNumber: string;
      narration: string;
      idempotencyKey: string;
    },
  ): Promise<PajVirtualAccountTransaction> {
    return VirtualAccountTransactionSchema.parse(
      await this.request(`${virtualAccountPath(externalUserId)}/withdrawals`, {
        method: 'POST',
        body: input,
        timeoutMs: REGISTRATION_TIMEOUT_MS,
      }),
    );
  }

  /** Null when the customer has no account, which includes a closed one. */
  async getVirtualAccount(
    externalUserId: string,
  ): Promise<PajVirtualAccount | null> {
    try {
      return VirtualAccountSchema.parse(
        await this.request(virtualAccountPath(externalUserId), {
          timeoutMs: DEFAULT_TIMEOUT_MS,
        }),
      );
    } catch (error) {
      if (error instanceof PajRequestError && error.status === 404) return null;
      throw error;
    }
  }

  /**
   * Newest first; `page` counts from 1. `from` is inclusive and `to`
   * exclusive, both by when PAJ recorded the payment.
   */
  async listVirtualAccountTransactions(
    externalUserId: string,
    range: { page: number; size: number; from?: Date; to?: Date },
  ): Promise<PajVirtualAccountTransactions> {
    const query = new URLSearchParams({
      page: `${range.page}`,
      size: `${range.size}`,
    });
    if (range.from) query.set('from', range.from.toISOString());
    if (range.to) query.set('to', range.to.toISOString());
    return VirtualAccountTransactionsSchema.parse(
      await this.request(
        `${virtualAccountPath(externalUserId)}/transactions?${query}`,
        { timeoutMs: DEFAULT_TIMEOUT_MS },
      ),
    );
  }

  /**
   * PAJ signs `{timestamp}.{raw body}` with HMAC-SHA256 and sends the hex
   * digest as `v1=<digest>`. The timestamp is inside the signed string, so a
   * captured delivery cannot be re-dated.
   */
  verifyWebhookSignature(
    rawBody: Buffer,
    timestamp: string | undefined,
    signature: string | undefined,
  ): void {
    const secret = this.config.get<string>('PAJ_WEBHOOK_SECRET') ?? '';
    // An empty key would let anyone sign a body that verifies.
    if (!secret) {
      throw new HttpException(
        'webhook verification is not configured',
        HttpStatus.UNAUTHORIZED,
      );
    }
    if (!timestamp || !signature?.startsWith(SIGNATURE_VERSION)) {
      throw new HttpException(
        'invalid webhook signature',
        HttpStatus.UNAUTHORIZED,
      );
    }
    const expected = createHmac('sha256', secret)
      .update(`${timestamp}.`)
      .update(rawBody)
      .digest('hex');
    const a = Buffer.from(expected, 'utf-8');
    const b = Buffer.from(signature.slice(SIGNATURE_VERSION.length), 'utf-8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new HttpException(
        'invalid webhook signature',
        HttpStatus.UNAUTHORIZED,
      );
    }
  }

  private async request(
    path: string,
    init: { method?: string; body?: unknown; timeoutMs: number },
  ): Promise<unknown> {
    const apiKey = this.config.get<string>('PAJ_API_KEY');
    if (!apiKey) throw new PajRequestError(0, 'PAJ_API_KEY is not configured');
    const base = this.config.getOrThrow<string>('PAJ_API_BASE');
    const response = await fetch(`${base}${path}`, {
      method: init.method ?? 'GET',
      redirect: 'error',
      headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(init.timeoutMs),
    });
    if (!response.ok) {
      throw new PajRequestError(
        response.status,
        `paj ${path} failed status=${response.status} ${await describe(response)}`,
      );
    }
    return response.json();
  }
}

function virtualAccountPath(externalUserId: string): string {
  return `/pub/v2/customers/${encodeURIComponent(externalUserId)}/virtual-account`;
}

function rampAmounts(input: RampCommon): Record<string, unknown> {
  if ((input.fiatAmount === undefined) === (input.amount === undefined)) {
    throw new PajRequestError(0, 'send exactly one of fiatAmount or amount');
  }
  return {
    ...(input.fiatAmount !== undefined ? { fiatAmount: input.fiatAmount } : {}),
    ...(input.amount !== undefined ? { amount: input.amount } : {}),
    ...(input.webhookURL ? { webhookURL: input.webhookURL } : {}),
    ...(input.externalUserId ? { externalUserId: input.externalUserId } : {}),
  };
}

/** Validation failures arrive as an array of messages, the rest as a string. */
async function describe(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    message?: string | string[];
  } | null;
  const message = body?.message;
  return Array.isArray(message) ? message.join(', ') : (message ?? '');
}
