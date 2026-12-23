import { API_BASE } from './config';
import { isFramed } from './frame';
import { formatMoney } from './money';
import { USDC_MINT } from './usdc';

/**
 * How a framed surface carries its merchant-scoped Session. The cookie is
 * HttpOnly, host-only and SameSite=Lax, so a third-party frame never sends it
 * and never gets one back; storage is the only carrier that survives there.
 * The popup keeps the cookie and touches neither of these.
 */
const SESSION_HEADER = 'X-Prydd-Checkout-Session';
const SESSION_STORAGE_KEY = 'prydd.checkout.session';

function readStoredSession(): string {
  try {
    return window.localStorage.getItem(SESSION_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeStoredSession(token: string): void {
  try {
    window.localStorage.setItem(SESSION_STORAGE_KEY, token);
  } catch {
    // A browser that refuses storage to a third-party frame costs the shopper
    // one-tap, not the Payment: the next visit runs the full passkey ceremony.
  }
}

/**
 * Payable and terminal intent statuses. The non-payable terminals
 * (succeeded, canceled, expired) let the surface render a terminal state
 * instead of a payable sheet. The backend owns the canonical set; the
 * surface only needs to distinguish payable from non-payable.
 */
export type IntentStatus =
  | 'requires_payment'
  | 'processing'
  | 'succeeded'
  | 'failed'
  | 'canceled'
  | 'expired';

/**
 * The checkout intent summary. camelCase per the backend's wire contract
 * (GET /checkout/intents/:reference). Carries the Merchant's own currency and
 * the figure they quoted, and deliberately no rate: a converted price is shown
 * from the quote pinned at creation, never recomputed here.
 */
export interface IntentView {
  reference: string;
  status: IntentStatus;
  merchantDisplayName: string;
  /** ISO 4217, whatever the Merchant priced in. */
  displayCurrency: string;
  displayAmountMinor: string;
  usdcSettlementRaw: string;
  merchantOrigin: string;
  sessionRecognized: boolean;
  /** A phone approval for this intent is already pending. */
  awaitingApproval?: boolean;
  expiresAt: string;
  livemode: boolean;
  /**
   * Backend-signed cancel return URL for redirect mode, used when a Consumer
   * backs out before authorize (no authorize response exists yet). The backend
   * signs it when it serves the summary; absent for popup-only intents.
   */
  cancelUrl?: string | null;
}

export interface AuthorizeInput {
  reference: string;
  /**
   * Provider-neutral wire name. In v1 the value is the Privy identity token,
   * present only on the ceremony path. The session path relies on the carried
   * Session instead.
   */
  providerToken?: string;
  /** The mint the shopper chose to pay from, after a `needs_choice`. */
  payWith?: string;
  /** The amount of it the shopper was shown, which a swap may not exceed. */
  payWithMaxRaw?: string;
  /** The Session a `needs_choice` handed back, carried on the follow-up call. */
  sessionToken?: string;
}

export type PayVerdict =
  | 'payable'
  | 'not_enough'
  | 'thin_market'
  | 'unsafe'
  | 'unpriced';

/** One asset the shopper could pay from, as the backend lists it. */
export interface PayOption {
  /** USDC's mint for "Dollars". */
  mint: string;
  label: string;
  iconUrl: string | null;
  verdict: PayVerdict;
  /** Plain words for a greyed option. */
  reason: string | null;
  /** What the order takes from this asset, e.g. "1.55M BONK"; null unless payable. */
  amountDisplay: string | null;
  /** `amountDisplay` in base units. Absent from older backends. */
  amountRaw?: string | null;
  holdingDisplay: string | null;
}

export interface PayWith {
  mint: string;
  label: string;
  amountRaw: string;
  decimals: number;
}

export interface TerminalResult {
  status: 'succeeded' | 'failed';
  redirectUrl?: string;
  cancelUrl?: string;
  /** The shopper holds other assets but has not turned on paying with them. */
  otherAssetsOff?: boolean;
}

/**
 * What authorize hands back.
 *
 * 'needs_signature' carries the Spend out of the Consumer's Account. The
 * passkey proves who they are and the Account's own signer moves the money,
 * which are two different things, so a Payment takes two calls: authorize to
 * be recognised and get the Spend, settle to hand back the signed bytes.
 */
export type AuthorizeResult = (
  | {
      status: 'needs_signature';
      unsignedTxBase64: string;
      /** Which of the Consumer's keys the Spend was compiled for. */
      signerAddress: string;
      executionCluster: 'devnet' | 'testnet' | 'mainnet-beta';
      /** Absent from older backends, which only ever build a spend. */
      route?: 'spending-limit' | 'checkout-swap';
      /** The asset a `checkout-swap` sells, and at most how much of it. */
      payWith?: PayWith;
      /** The shopper holds other assets but has not turned on paying with them. */
      otherAssetsOff?: boolean;
    }
  | {
      status: 'needs_choice';
      sessionToken: string;
      /** Payable first, then the rest, greyed. */
      options: PayOption[];
    }
  | TerminalResult
) & {
  /** Present only for a header-carried Session; a cookie rotates in place. */
  sessionToken?: string;
};

export interface SettleInput {
  reference: string;
  signedTxBase64: string;
}

export interface SettlementPollingOptions {
  signal?: AbortSignal;
  pollIntervalMs?: number;
}

export const NON_PAYABLE_STATUSES: ReadonlySet<IntentStatus> = new Set([
  'succeeded',
  'canceled',
  'expired',
]);

export function isNonPayable(status: IntentStatus): boolean {
  return NON_PAYABLE_STATUSES.has(status);
}

export type CheckoutErrorCode =
  | 'INSUFFICIENT_BALANCE'
  | 'INTENT_EXPIRED'
  | 'PAYMENT_PROCESSING'
  /** Above the band one signature carries; only the Prydd app can finish it. */
  | 'APPROVAL_REQUIRED'
  /** The passkey belongs to an identity with no Prydd Account. */
  | 'UNKNOWN_CONSUMER'
  /** The chosen asset cannot pay this order. */
  | 'PAY_WITH_UNAVAILABLE'
  /** The chosen asset could pay, but no price could be held for it right now. */
  | 'CHECKOUT_SWAP_UNAVAILABLE'
  | 'UNKNOWN';

export class CheckoutApiError extends Error {
  readonly code: CheckoutErrorCode;
  readonly status: number;
  readonly otherAssetsOff: boolean;
  constructor(
    code: CheckoutErrorCode,
    message: string,
    status: number,
    otherAssetsOff = false,
  ) {
    super(message);
    this.name = 'CheckoutApiError';
    this.code = code;
    this.status = status;
    this.otherAssetsOff = otherAssetsOff;
  }
}

export function toErrorCode(raw: unknown): CheckoutErrorCode {
  switch (raw) {
    case 'INSUFFICIENT_BALANCE':
    case 'INTENT_EXPIRED':
    case 'PAYMENT_PROCESSING':
    case 'APPROVAL_REQUIRED':
    case 'UNKNOWN_CONSUMER':
    case 'PAY_WITH_UNAVAILABLE':
    case 'CHECKOUT_SWAP_UNAVAILABLE':
      return raw;
    default:
      return 'UNKNOWN';
  }
}

const useFixture = import.meta.env.DEV && API_BASE === '';

const fixtureParams = () => new URLSearchParams(window.location.search);
const FIXTURE_APPROVAL_KEY = 'prydd.fixture.approvalAt';

/**
 * Local design fixture. `?amount=<cents>` prices the order in dollars,
 * `?approval=1` walks the above-limit path, approving on the "phone" a few
 * seconds after the request, and `?choice=1` offers a choice of assets to pay
 * from.
 */
function fixtureStatus(): IntentStatus {
  const at = Number(sessionStorage.getItem(FIXTURE_APPROVAL_KEY));
  if (!at) return 'requires_payment';
  const elapsed = Date.now() - at;
  if (elapsed > 9_000) {
    sessionStorage.removeItem(FIXTURE_APPROVAL_KEY);
    return 'succeeded';
  }
  if (elapsed > 6_000) return 'processing';
  return 'requires_payment';
}

function fixtureIntent(reference: string): IntentView {
  const cents = fixtureParams().get('amount') ?? '4800';
  return {
    reference,
    status: fixtureStatus(),
    merchantDisplayName: 'Prydd Supply',
    displayCurrency: 'USD',
    displayAmountMinor: cents,
    usdcSettlementRaw: `${cents}0000`,
    merchantOrigin: window.location.origin,
    // Both fixture states stay reachable: `?recognized=1` demos the one-tap
    // return visit, without it the full passkey ceremony shows.
    sessionRecognized: new URLSearchParams(window.location.search).has(
      'recognized',
    ),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    livemode: false,
  };
}

const FIXTURE_USDC = USDC_MINT.devnet!;

export const FIXTURE_PAY_OPTIONS: PayOption[] = [
  {
    mint: FIXTURE_USDC,
    label: 'Dollars',
    iconUrl: null,
    verdict: 'payable',
    reason: null,
    amountDisplay: '$48.00',
    holdingDisplay: '$61.20',
  },
  {
    mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    label: 'Jupiter',
    iconUrl:
      'https://coin-images.coingecko.com/coins/images/34188/large/jup.png?1704266489',
    verdict: 'payable',
    reason: null,
    amountDisplay: '92.31 JUP',
    holdingDisplay: '$212.40',
  },
  {
    mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
    label: 'Bonk',
    iconUrl:
      'https://coin-images.coingecko.com/coins/images/28600/large/bonk.jpg?1696527587',
    verdict: 'payable',
    reason: null,
    amountDisplay: '2.18M BONK',
    holdingDisplay: '$96.75',
  },
  {
    mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
    label: 'dogwifhat',
    iconUrl:
      'https://coin-images.coingecko.com/coins/images/33566/large/dogwifhat.jpg?1702499428',
    verdict: 'thin_market',
    reason: 'Not enough trading to cover this',
    amountDisplay: null,
    holdingDisplay: '$140.10',
  },
];

function fixtureAuthorize(input: AuthorizeInput): AuthorizeResult {
  if (!input.payWith) {
    return {
      status: 'needs_choice',
      sessionToken: 'fixture-session',
      options: FIXTURE_PAY_OPTIONS.map((option) =>
        option.mint === FIXTURE_USDC
          ? {
              ...option,
              amountDisplay: formatMoney(
                'USD',
                fixtureParams().get('amount') ?? '4800',
              ),
            }
          : option,
      ),
    };
  }
  const chosen = FIXTURE_PAY_OPTIONS.find((o) => o.mint === input.payWith);
  if (!chosen || chosen.verdict !== 'payable') {
    throw new CheckoutApiError('PAY_WITH_UNAVAILABLE', 'fixture', 409);
  }
  return {
    status: 'needs_signature',
    // Not a transaction: the fixture never reaches a signer.
    unsignedTxBase64: '',
    signerAddress: '11111111111111111111111111111111',
    executionCluster: 'devnet',
    route: 'checkout-swap',
    payWith: {
      mint: chosen.mint,
      label: chosen.label,
      amountRaw: '1',
      decimals: 0,
    },
  };
}

async function request<T>(
  path: string,
  init?: RequestInit,
  sessionToken?: string,
): Promise<T> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  // Sent even when empty: it is what tells the backend to hand a rotated or
  // freshly issued Session back in the body rather than only on a cookie.
  if (isFramed()) headers[SESSION_HEADER] = readStoredSession();
  if (sessionToken) headers[SESSION_HEADER] = sessionToken;

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: 'include',
    headers,
  });

  if (!res.ok) {
    let code: CheckoutErrorCode = 'UNKNOWN';
    let message = `Request failed with ${res.status}`;
    let otherAssetsOff = false;
    try {
      const body = (await res.json()) as {
        code?: unknown;
        message?: unknown;
        otherAssetsOff?: unknown;
      };
      otherAssetsOff = body.otherAssetsOff === true;
      code = toErrorCode(body.code);
      if (typeof body.message === 'string') message = body.message;
    } catch {
      // Non-JSON error body; keep the status-derived defaults.
    }
    throw new CheckoutApiError(code, message, res.status, otherAssetsOff);
  }

  return (await res.json()) as T;
}

export async function getIntent(
  reference: string,
  opener: string | null = null,
): Promise<IntentView> {
  if (useFixture) return fixtureIntent(reference);
  const query = opener ? `?opener=${encodeURIComponent(opener)}` : '';
  const raw = await request<IntentView & { status: string }>(
    `/checkout/intents/${encodeURIComponent(reference)}${query}`,
  );
  return { ...raw, status: toIntentStatus(raw.status) };
}

/**
 * The backend names its lifecycle stages (created, authorized, settling); the
 * surface only needs waiting, approved-and-settling, or an outcome. An
 * authorized intent still counts as waiting: a Consumer who opens the phone
 * prompt and then declines ends on canceled, never on "approved".
 */
export function toIntentStatus(raw: string): IntentStatus {
  switch (raw) {
    case 'created':
    case 'authorized':
    case 'requires_payment':
      return 'requires_payment';
    case 'settling':
    case 'processing':
      return 'processing';
    case 'succeeded':
    case 'failed':
    case 'canceled':
    case 'expired':
      return raw;
    default:
      return 'requires_payment';
  }
}

export async function authorize(
  input: AuthorizeInput,
): Promise<AuthorizeResult> {
  if (useFixture) {
    await new Promise((resolve) => setTimeout(resolve, 900));
    if (fixtureParams().has('approval')) {
      sessionStorage.setItem(FIXTURE_APPROVAL_KEY, String(Date.now()));
      throw new CheckoutApiError('APPROVAL_REQUIRED', 'fixture', 403);
    }
    if (fixtureParams().has('choice')) return fixtureAuthorize(input);
    return { status: 'succeeded' };
  }
  const { sessionToken, ...body } = input;
  const result = await request<AuthorizeResult>(
    '/checkout/authorize',
    { method: 'POST', body: JSON.stringify(body) },
    sessionToken,
  );
  if (result.sessionToken) writeStoredSession(result.sessionToken);
  return result;
}

/** Hands the signed Spend back. This is where the money actually moves. */
export async function settle(
  input: SettleInput,
  signal?: AbortSignal,
): Promise<TerminalResult> {
  if (useFixture) return { status: 'succeeded' };
  return request<TerminalResult>('/checkout/settle', {
    method: 'POST',
    body: JSON.stringify(input),
    signal,
  });
}

function waitForNextSettlementPoll(
  delayMs: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timeout);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const timeout = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Redirect checkout has no merchant window to notify when submission wins the
 * timeout race. Re-submit the same signed bytes until the backend can return
 * the terminal result and its signed return URL.
 */
export async function settleUntilTerminal(
  input: SettleInput,
  options: SettlementPollingOptions = {},
): Promise<TerminalResult> {
  const { signal, pollIntervalMs = 1_000 } = options;
  for (;;) {
    try {
      return await settle(input, signal);
    } catch (err) {
      if (
        !(err instanceof CheckoutApiError) ||
        err.code !== 'PAYMENT_PROCESSING'
      ) {
        throw err;
      }
      await waitForNextSettlementPoll(pollIntervalMs, signal);
    }
  }
}
