// Exercise the actual lazy payment chunk without Node globals or real credentials.
import { chromium } from 'playwright';
import { preview } from 'vite';

const server = await preview({
  preview: { host: '127.0.0.1', port: 4187, strictPort: true },
});
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage();
  const origin = 'http://127.0.0.1:4187';
  const reference = 'pi_aaaaaaaaaaaaaaaaaaaaaaaa';
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/pay/api/checkout/intents/' + reference) {
      return route.fulfill({
        json: {
          reference,
          status: 'created',
          merchantDisplayName: 'Test Shop',
          displayCurrency: 'USD',
          displayAmountMinor: '800',
          usdcSettlementRaw: '8000000',
          merchantOrigin: 'https://shop.example',
          sessionRecognized: false,
          expiresAt: new Date(Date.now() + 600000).toISOString(),
          livemode: true,
        },
      });
    }
    return route.continue();
  });
  const crash = new Promise((_, reject) => page.on('pageerror', reject));
  await Promise.race([
    crash,
    (async () => {
      await page.goto(
        origin +
          '/pay/?mode=popup&nonce=0123456789abcdef0123456789abcdef&intent=' +
          reference,
      );
      await page
        .getByRole('button', { name: 'Pay with passkey', exact: true })
        .waitFor({ timeout: 15000 });
    })(),
  ]);
} finally {
  await browser?.close();
  await server.close();
}
