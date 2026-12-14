import type { ReactNode } from 'react';
import type { IntentView } from '../lib/api';
import { MerchantLine } from './PaymentSheet';
import { PassageMark } from './glyphs';

function SheetHead({ intent }: { intent?: IntentView }) {
  return (
    <header className="sheet-head">
      <span className="brand" role="img" aria-label="Prydd">
        <PassageMark className="brand-mark" />
        <span aria-hidden="true">PRYDD</span>
      </span>
      {intent && <MerchantLine intent={intent} />}
    </header>
  );
}

/** Stable Checkout chrome while the payment changes state. */
export function StatusSheet({ children }: { children: ReactNode }) {
  return (
    <main className="payment-stage">
      <section className="payment-sheet" aria-label="Prydd Checkout">
        <SheetHead />
        <div className="payment-state">{children}</div>
      </section>
    </main>
  );
}

export function PayShell({
  intent,
  labelledBy,
  children,
}: {
  intent: IntentView;
  labelledBy: string;
  children: ReactNode;
}) {
  return (
    <main className="payment-stage">
      <section className="payment-sheet" aria-labelledby={labelledBy}>
        <SheetHead intent={intent} />
        {children}
      </section>
    </main>
  );
}
