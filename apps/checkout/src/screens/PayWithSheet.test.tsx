// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PayWithSheet } from './PayWithSheet';
import { FIXTURE_PAY_OPTIONS, type IntentView } from '../lib/api';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const intent = {
  merchantDisplayName: 'Chowderr',
  merchantOrigin: 'https://chowderr.example',
  displayCurrency: 'USD',
  displayAmountMinor: '4800',
  usdcSettlementRaw: '48000000',
  expiresAt: '2026-09-20T12:00:00Z',
} as IntentView;

const [dollars, sol, bonk, wif] = FIXTURE_PAY_OPTIONS;

let root: Root;
let container: HTMLDivElement;
function render(content: ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(content));
}
function confirmButton() {
  const button = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent === 'Confirm payment',
  );
  if (!button) throw new Error('Missing confirm button');
  return button;
}
function radioFor(label: string) {
  const row = Array.from(container.querySelectorAll('label')).find((l) =>
    l.textContent?.includes(label),
  );
  const input = row?.querySelector('input');
  if (!input) throw new Error(`Missing option: ${label}`);
  return input;
}
/**
 * jsdom can only dispatch untrusted clicks, which the sheet rightly ignores,
 * so a shopper's real tap is stood in for by calling the handler React holds.
 */
function trustedClick(button: HTMLButtonElement) {
  const propsKey = Object.keys(button).find((k) =>
    k.startsWith('__reactProps$'),
  )!;
  const props = (
    button as unknown as Record<string, { onClick: (e: unknown) => void }>
  )[propsKey]!;
  act(() => props.onClick({ isTrusted: true }));
}
function arm() {
  act(() => {
    window.dispatchEvent(new Event('pointermove'));
    vi.advanceTimersByTime(500);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-20T11:00:00Z'));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('Pay with', () => {
  it('keeps the total first and lists every asset with what it costs', () => {
    render(
      <PayWithSheet
        intent={intent}
        options={FIXTURE_PAY_OPTIONS}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const text = container.textContent ?? '';
    expect(text.indexOf('$48')).toBeLessThan(text.indexOf('Pay with'));
    expect(text).toContain(bonk!.amountDisplay);
    expect(text).toContain(sol!.amountDisplay);
    expect(text).toContain(wif!.reason);
  });

  it('starts on the first payable asset', () => {
    render(
      <PayWithSheet
        intent={intent}
        options={FIXTURE_PAY_OPTIONS}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(radioFor(dollars!.label).checked).toBe(true);
  });

  it('greys an asset that cannot pay and will not select it', () => {
    render(
      <PayWithSheet
        intent={intent}
        options={FIXTURE_PAY_OPTIONS}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const greyed = radioFor(wif!.label);
    expect(greyed.disabled).toBe(true);
    expect(greyed.closest('label')?.hasAttribute('data-unavailable')).toBe(
      true,
    );
    expect(container.textContent).not.toContain(wif!.holdingDisplay);
  });

  it('confirms the asset picked, once armed', () => {
    const confirm = vi.fn();
    render(
      <PayWithSheet
        intent={intent}
        options={FIXTURE_PAY_OPTIONS}
        onConfirm={confirm}
        onCancel={vi.fn()}
      />,
    );
    act(() => radioFor(bonk!.label).click());
    trustedClick(confirmButton());
    expect(confirm).not.toHaveBeenCalled();
    arm();
    trustedClick(confirmButton());
    expect(confirm).toHaveBeenCalledWith(bonk!.mint);
  });

  it('ignores a synthetic click', () => {
    const confirm = vi.fn();
    render(
      <PayWithSheet
        intent={intent}
        options={FIXTURE_PAY_OPTIONS}
        onConfirm={confirm}
        onCancel={vi.fn()}
      />,
    );
    arm();
    act(() => confirmButton().click());
    expect(confirm).not.toHaveBeenCalled();
  });

  it('credits CoinGecko with its logo, linked', () => {
    render(
      <PayWithSheet
        intent={intent}
        options={FIXTURE_PAY_OPTIONS}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const link = container.querySelector<HTMLAnchorElement>(
      'a[href^="https://www.coingecko.com/en/api"]',
    );
    expect(link?.getAttribute('aria-label')).toBe('CoinGecko');
    expect(link?.querySelectorAll('img.attribution-logo')).toHaveLength(2);
    expect(link?.closest('p')?.textContent).toBe('Price data provided by');
  });

  it('locks the list and both buttons while paying', () => {
    const cancel = vi.fn();
    render(
      <PayWithSheet
        intent={intent}
        options={FIXTURE_PAY_OPTIONS}
        onConfirm={vi.fn()}
        onCancel={cancel}
        busy
      />,
    );
    expect(container.querySelector('fieldset')?.disabled).toBe(true);
    const buttons = Array.from(container.querySelectorAll('button'));
    expect(buttons.every((b) => b.disabled)).toBe(true);
    expect(container.textContent).toContain('Confirming');
  });

  it('cannot confirm when nothing can pay', () => {
    render(
      <PayWithSheet
        intent={intent}
        options={[wif!]}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    arm();
    expect(confirmButton().disabled).toBe(true);
  });
});
