import { useCallback, useEffect, useRef, useState } from 'react';
import { PrivyProvider } from '@privy-io/react-auth';
import { usePasskeyCeremony } from '../ceremony/passkey';
import { PRIVY_APP_ID } from '../lib/config';
import { solanaRpcs } from '../lib/solana';
import {
  authorize,
  CheckoutApiError,
  settle,
  settleUntilTerminal,
  type AuthorizeResult,
  type IntentView,
  type PayOption,
  type TerminalResult,
} from '../lib/api';
import { ConfirmSheet } from './ConfirmSheet';
import { CancelButton, ExpiredNotice, PayButton } from './PayButton';
import { PaymentSheet } from './PaymentSheet';
import { PayWithSheet } from './PayWithSheet';
import { quoteExpired, useQuoteExpired } from '../lib/useQuoteExpired';
import { analytics, intentAmountBucket } from '../lib/analytics';
import { fetchPayoutWallet, payingStoreOrigin } from '../lib/payoutWallet';

export interface PaymentFlowProps {
  intent: IntentView;
  onTerminal: (result: TerminalResult) => void;
  onError: (err: unknown) => void;
  onCancel: () => void;
  waitForTerminal?: boolean;
  /** The store page that opened this checkout, from the launch URL. */
  opener?: string | null;
}

function PaymentFlowInner({
  intent,
  onTerminal,
  onError,
  onCancel,
  waitForTerminal = false,
  opener = null,
}: PaymentFlowProps) {
  const { runCeremony, signSpend, signCheckoutSwap, forgetIdentity } =
    usePasskeyCeremony();
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<{
    options: PayOption[];
    sessionToken: string;
  } | null>(null);
  const [choiceUnavailable, setChoiceUnavailable] = useState(false);
  const [failed, setFailed] = useState(false);
  const [wrongPasskey, setWrongPasskey] = useState(false);
  const confirmed = useRef<PayOption | null>(null);
  const inFlight = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const expired = useQuoteExpired(intent.expiresAt);

  useEffect(
    () => () => {
      abort.current?.abort();
    },
    [],
  );

  useEffect(() => {
    if (expired) analytics.track('checkout_quote_expired', {});
  }, [expired]);

  /**
   * Everything after authorize: a choice of asset to show, an outcome to
   * report, or a payment to check, sign and hand back.
   */
  const complete = useCallback(
    async (result: AuthorizeResult, controller: AbortController) => {
      if (result.status === 'needs_choice') {
        setChoice({
          options: result.options,
          sessionToken: result.sessionToken,
        });
        return;
      }
      if (result.status !== 'needs_signature') {
        onTerminal(result);
        return;
      }
      let signedTxBase64: string;
      if (result.route === 'checkout-swap') {
        if (!result.payWith) {
          throw new Error('a payment from another asset names no asset');
        }
        const shown = confirmed.current;
        if (
          shown?.amountRaw &&
          (shown.mint !== result.payWith.mint ||
            BigInt(result.payWith.amountRaw) > BigInt(shown.amountRaw))
        ) {
          throw new Error('the payment sells more than the shopper confirmed');
        }
        signedTxBase64 = await signCheckoutSwap(
          result.unsignedTxBase64,
          result.signerAddress,
          result.executionCluster,
          intent.usdcSettlementRaw,
          result.payWith,
        );
      } else {
        const payoutWallet = await fetchPayoutWallet(
          payingStoreOrigin(intent.merchantOrigin, opener),
          result.executionCluster,
          { signal: controller.signal },
        );
        signedTxBase64 = await signSpend(
          result.unsignedTxBase64,
          result.signerAddress,
          result.executionCluster,
          intent.usdcSettlementRaw,
          payoutWallet,
        );
      }
      const input = { reference: intent.reference, signedTxBase64 };
      const settled = waitForTerminal
        ? await settleUntilTerminal(input, { signal: controller.signal })
        : await settle(input, controller.signal);
      onTerminal({ ...settled, otherAssetsOff: result.otherAssetsOff });
    },
    [intent, opener, signSpend, signCheckoutSwap, onTerminal, waitForTerminal],
  );

  const track = useCallback(
    (authorized: Promise<AuthorizeResult>, controller: AbortController) => {
      authorized
        .then((result) => complete(result, controller))
        .catch(async (err: unknown) => {
          if (controller.signal.aborted) return;
          if (
            err instanceof CheckoutApiError &&
            err.code === 'UNKNOWN_CONSUMER'
          ) {
            // Nothing was charged and the intent is still payable: let the
            // shopper pick another passkey here instead of ending the checkout.
            analytics.track('checkout_failed', {
              reason: 'unknown_consumer',
              stage: 'sign_in',
            });
            await forgetIdentity().catch(() => undefined);
            setWrongPasskey(true);
            return;
          }
          if (
            err instanceof CheckoutApiError &&
            (err.code === 'PAY_WITH_UNAVAILABLE' ||
              err.code === 'CHECKOUT_SWAP_UNAVAILABLE')
          ) {
            // Nothing was authorized: the shopper can pick something else.
            setChoiceUnavailable(true);
            return;
          }
          setFailed(true);
          onError(err);
        })
        .finally(() => {
          if (abort.current === controller) abort.current = null;
          inFlight.current = false;
          setBusy(false);
        });
    },
    [complete, forgetIdentity, onError],
  );

  /**
   * The whole Payment, in the order the security model requires: prove who the
   * Consumer is, get the Spend the backend built out of their Account, sign it
   * with the Account's own signer, hand the bytes back.
   *
   * A recognised Session only shortens the sheet; the passkey is presented on
   * every tap, because recognition is not a signature and the money does not
   * move without one.
   */
  const run = useCallback(() => {
    if (inFlight.current || quoteExpired(intent.expiresAt)) return;
    inFlight.current = true;
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setFailed(false);
    setWrongPasskey(false);
    setChoiceUnavailable(false);
    confirmed.current = null;
    analytics.track('checkout_confirmed', {
      amount_bucket: intentAmountBucket(intent),
    });
    analytics.track('checkout_sign_in_started', { method: 'passkey' });
    // No awaited fetch before the ceremony call, so Safari user activation holds.
    // A recognised Session runs it too, and sends the identity it proves: the
    // backend then authorizes whoever owns the passkey just chosen, not the
    // Session's Consumer, so a different or unfinished identity is caught.
    const credential = runCeremony().then((result) => {
      analytics.track('checkout_signed_in', { method: 'passkey' });
      return result.providerToken;
    });

    track(
      credential.then((providerToken) =>
        authorize({ reference: intent.reference, providerToken }),
      ),
      controller,
    );
  }, [intent, runCeremony, track]);

  const payWith = useCallback(
    (mint: string) => {
      if (!choice || inFlight.current || quoteExpired(intent.expiresAt)) return;
      const option = choice.options.find((o) => o.mint === mint) ?? null;
      confirmed.current = option;
      inFlight.current = true;
      const controller = new AbortController();
      abort.current = controller;
      setBusy(true);
      setChoiceUnavailable(false);
      track(
        authorize({
          reference: intent.reference,
          payWith: mint,
          payWithMaxRaw: option?.amountRaw ?? undefined,
          sessionToken: choice.sessionToken,
        }),
        controller,
      );
    },
    [choice, intent, track],
  );

  const wrongPasskeyNotice = wrongPasskey ? (
    <p role="alert" className="notice">
      That passkey isn&rsquo;t linked to a Prydd account. Try again and choose
      the one you use in the Prydd app.
    </p>
  ) : null;

  // With one payable asset no list was shown, so the refusal lands here.
  const unavailableNotice =
    choiceUnavailable && !choice ? (
      <p role="alert" className="notice">
        Your balance can&rsquo;t pay for this right now. Try again in a moment.
      </p>
    ) : null;

  if (choice) {
    return (
      <PayWithSheet
        intent={intent}
        options={choice.options}
        onConfirm={payWith}
        onCancel={onCancel}
        busy={busy}
        notice={
          choiceUnavailable ? (
            <p role="alert" className="notice">
              That can&rsquo;t pay for this right now. Choose another.
            </p>
          ) : null
        }
      />
    );
  }

  if (intent.sessionRecognized) {
    return (
      <ConfirmSheet
        intent={intent}
        onConfirm={run}
        onCancel={onCancel}
        busy={busy}
        notice={wrongPasskeyNotice ?? unavailableNotice}
      />
    );
  }

  return (
    <PaymentSheet intent={intent}>
      {expired && !busy && <ExpiredNotice />}
      {!busy && (wrongPasskeyNotice ?? unavailableNotice)}
      {failed ? (
        <>
          <p role="alert" className="notice">
            That did not go through. Try again in a moment.
          </p>
          <PayButton
            label="Try again"
            busy={false}
            disabled={false}
            onClick={() => window.location.reload()}
          />
        </>
      ) : (
        <PayButton
          label={
            busy
              ? 'Waiting for passkey'
              : expired
                ? 'Quote expired'
                : 'Pay with passkey'
          }
          busy={busy}
          disabled={busy || expired}
          onClick={run}
        />
      )}
      <CancelButton onClick={onCancel} disabled={busy} />
    </PaymentSheet>
  );
}

/**
 * The code-split payment screen. PrivyProvider and every Privy web SDK import
 * live on this lazily loaded chunk, off the popup-interactive first paint. rp.id
 * is set to prydd.co through the Privy app configuration (see the ceremony
 * module).
 *
 * The whole Payment runs inside this tree rather than in App, because signing
 * the Spend needs the provider mounted just as much as the passkey prompt does.
 */
export default function PaymentFlow(props: PaymentFlowProps) {
  return (
    <PrivyProvider
      appId={PRIVY_APP_ID}
      config={{ solana: { rpcs: solanaRpcs } }}
    >
      <PaymentFlowInner {...props} />
    </PrivyProvider>
  );
}
