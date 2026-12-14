import { useState, type MouseEvent, type ReactNode } from 'react';
import coingeckoOnDark from '../assets/coingecko-on-dark.svg';
import coingeckoOnLight from '../assets/coingecko-on-light.svg';
import type { IntentView, PayOption } from '../lib/api';
import { isUsdcMint } from '../lib/usdc';
import { quoteExpired, useQuoteExpired } from '../lib/useQuoteExpired';
import { useArming } from './ConfirmSheet';
import { CancelButton, ExpiredNotice, PayButton } from './PayButton';
import { CashChip, OrderTotal } from './PaymentSheet';
import { PayShell } from './StatusSheet';

interface PayWithSheetProps {
  intent: IntentView;
  options: PayOption[];
  onConfirm: (mint: string) => void;
  onCancel: () => void;
  busy?: boolean;
  /** Guidance from the last attempt, shown above the button. */
  notice?: ReactNode;
}

const COINGECKO_ATTRIBUTION_URL =
  'https://www.coingecko.com/en/api?utm_source=prydd&utm_medium=referral';

function AssetMark({ option }: { option: PayOption }) {
  const [broken, setBroken] = useState(false);
  if (isUsdcMint(option.mint)) return <CashChip />;
  if (option.iconUrl && !broken) {
    return (
      <img
        className="asset-mark"
        src={option.iconUrl}
        alt=""
        width={22}
        height={22}
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
      />
    );
  }
  return (
    <span className="asset-mark asset-mark-letter" aria-hidden="true">
      {option.label.slice(0, 1).toUpperCase()}
    </span>
  );
}

/**
 * Shown when more than one asset could pay. The order total stays the first
 * thing read; the list under it only answers "from what". Greyed assets stay
 * listed with the reason they cannot pay, so a shopper who expected one is
 * not left wondering where it went.
 */
export function PayWithSheet({
  intent,
  options,
  onConfirm,
  onCancel,
  busy = false,
  notice,
}: PayWithSheetProps) {
  const [selected, setSelected] = useState<string | null>(
    () => options.find((o) => o.verdict === 'payable')?.mint ?? null,
  );
  const armed = useArming();
  const expired = useQuoteExpired(intent.expiresAt);

  const handleConfirm = (event: MouseEvent<HTMLButtonElement>) => {
    if (!event.isTrusted) return;
    if (!armed || busy || !selected || quoteExpired(intent.expiresAt)) return;
    onConfirm(selected);
  };

  return (
    <PayShell intent={intent} labelledBy="payment-title">
      <OrderTotal intent={intent} titleId="payment-title" />
      <fieldset className="pay-with" disabled={busy}>
        <legend className="pay-with-label">Pay with</legend>
        <div className="payment-more-info">
          {options.map((option) => {
            const payable = option.verdict === 'payable';
            return (
              <label
                key={option.mint}
                className="row pay-option"
                data-unavailable={payable ? undefined : ''}
              >
                <input
                  type="radio"
                  name="pay-with"
                  className="sr-only"
                  value={option.mint}
                  checked={selected === option.mint}
                  disabled={!payable}
                  onChange={() => setSelected(option.mint)}
                />
                <span className="pay-option-asset">
                  <AssetMark option={option} />
                  <span className="pay-option-text">
                    <span className="pay-option-name">{option.label}</span>
                    {!payable && option.reason && (
                      <span className="pay-option-reason">{option.reason}</span>
                    )}
                  </span>
                </span>
                {payable && (
                  <span className="pay-option-amount">
                    {option.amountDisplay}
                  </span>
                )}
                <span className="pay-option-radio" aria-hidden="true" />
              </label>
            );
          })}
        </div>
        <p className="attribution">
          <span>Price data provided by</span>
          <a
            href={COINGECKO_ATTRIBUTION_URL}
            target="_blank"
            rel="noreferrer"
            aria-label="CoinGecko"
          >
            <img
              className="attribution-logo attribution-logo-dark"
              src={coingeckoOnDark}
              alt=""
              width={73}
              height={16}
            />
            <img
              className="attribution-logo attribution-logo-light"
              src={coingeckoOnLight}
              alt=""
              width={73}
              height={16}
            />
          </a>
        </p>
      </fieldset>
      <div className="payment-actions">
        {expired && !busy && <ExpiredNotice />}
        {!busy && notice}
        <PayButton
          label={
            busy ? 'Confirming' : expired ? 'Quote expired' : 'Confirm payment'
          }
          busy={busy}
          disabled={busy || !armed || expired || !selected}
          onClick={handleConfirm}
        />
        <CancelButton onClick={onCancel} disabled={busy} />
      </div>
    </PayShell>
  );
}
