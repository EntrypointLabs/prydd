import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { InsufficientBalance } from './InsufficientBalance';

describe('Not enough Cash', () => {
  it.each([true, false])('with otherAssetsOff=%s', (otherAssetsOff) => {
    const html = renderToStaticMarkup(
      <InsufficientBalance
        onCancel={() => undefined}
        otherAssetsOff={otherAssetsOff}
      />,
    );
    expect(html).toContain('Not enough Cash');
    expect(html.includes('pay with other assets')).toBe(otherAssetsOff);
  });
});
