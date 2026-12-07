import { useEffect, useState } from 'react';
import { authorize, CheckoutApiError, type PayOption } from '../lib/api';
import { PaymentSheet } from './PaymentSheet';
import { PayWithSheet } from './PayWithSheet';
import type { PaymentFlowProps } from './PaymentFlow';

const DISABLED_NOTICE =
  'Payment approval is disabled in this development build. No Payment has been submitted. Return to the store and use a signing-enabled build.';

/**
 * Privy-free stand-in for the payment flow, used when the build is compiled
 * with VITE_ENABLE_PRIVY=false. Never simulates a successful Payment.
 *
 * With `?choice=1` it asks authorize for the asset choice up front, so the
 * Pay with screen can be looked at without a passkey.
 */
export default function PaymentFlowStub({
  intent,
  onCancel,
}: PaymentFlowProps) {
  const [choice, setChoice] = useState<{
    options: PayOption[];
    sessionToken: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has('choice')) return;
    let stale = false;
    void authorize({ reference: intent.reference }).then((result) => {
      if (!stale && result.status === 'needs_choice') {
        setChoice({
          options: result.options,
          sessionToken: result.sessionToken,
        });
      }
    });
    return () => {
      stale = true;
    };
  }, [intent.reference]);

  if (choice) {
    const confirm = (mint: string) => {
      setBusy(true);
      setNotice(null);
      authorize({
        reference: intent.reference,
        payWith: mint,
        sessionToken: choice.sessionToken,
      })
        .then(() => setNotice(DISABLED_NOTICE))
        .catch((err: unknown) =>
          setNotice(
            err instanceof CheckoutApiError
              ? `${err.code}: ${err.message}`
              : String(err),
          ),
        )
        .finally(() => setBusy(false));
    };
    return (
      <PayWithSheet
        intent={intent}
        options={choice.options}
        onConfirm={confirm}
        onCancel={onCancel}
        busy={busy}
        notice={
          notice ? (
            <p role="alert" className="notice">
              {notice}
            </p>
          ) : null
        }
      />
    );
  }

  return (
    <PaymentSheet intent={intent}>
      <p className="text-brand-muted mt-6 text-sm leading-relaxed">
        {DISABLED_NOTICE}
      </p>
      <button
        type="button"
        onClick={onCancel}
        className="text-brand-muted mt-2 w-full py-3 text-sm"
      >
        Cancel
      </button>
    </PaymentSheet>
  );
}
