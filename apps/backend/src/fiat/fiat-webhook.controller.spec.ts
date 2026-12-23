import type { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { PajClient } from '../settlement/providers/paj/paj.client';
import { FiatWebhookController } from './fiat-webhook.controller';
import type { FiatService } from './fiat.service';
import type { NamedAccountsService } from './named-accounts/named-accounts.service';
import type { PaycrestClient } from './providers/paycrest/paycrest.client';
import type { FiatVerificationService } from './verification/verification.service';

const SECRET = 'whsec_test';

describe('FiatWebhookController PAJ payments', () => {
  const applyHook = jest.fn();
  const controller = new FiatWebhookController(
    {} as FiatService,
    {} as PaycrestClient,
    {} as FiatVerificationService,
    new PajClient({
      get: (key: string) => (key === 'PAJ_WEBHOOK_SECRET' ? SECRET : undefined),
    } as unknown as ConfigService),
    { applyHook } as unknown as NamedAccountsService,
  );
  const body = {
    event: 'virtual_account.credited',
    externalUserId: 'ext_ada',
    amount: 5000,
  };
  const raw = Buffer.from(JSON.stringify(body));
  const now = () => `${Math.floor(Date.now() / 1000)}`;
  const sign = (timestamp: string, bytes = raw) =>
    `v1=${createHmac('sha256', SECRET).update(`${timestamp}.`).update(bytes).digest('hex')}`;
  const request = (bytes?: Buffer) =>
    ({ rawBody: bytes }) as Parameters<FiatWebhookController['pajPayment']>[0];

  beforeEach(() => applyHook.mockReset().mockResolvedValue(true));

  it('passes a signed, fresh delivery on', async () => {
    const timestamp = now();

    await expect(
      controller.pajPayment(request(raw), timestamp, sign(timestamp)),
    ).resolves.toEqual({ ok: true });
    expect(applyHook).toHaveBeenCalledWith(body);
  });

  it('answers a delivery for nobody of ours as skipped', async () => {
    applyHook.mockResolvedValue(false);
    const timestamp = now();

    await expect(
      controller.pajPayment(request(raw), timestamp, sign(timestamp)),
    ).resolves.toEqual({ ok: true, skipped: true });
  });

  it('refuses a body that does not match its signature', async () => {
    const timestamp = now();
    const forged = Buffer.from(JSON.stringify({ ...body, amount: 9_000_000 }));

    await expect(
      controller.pajPayment(request(forged), timestamp, sign(timestamp)),
    ).rejects.toMatchObject({ status: 401 });
    expect(applyHook).not.toHaveBeenCalled();
  });

  it('refuses a signed delivery replayed later', async () => {
    const timestamp = `${Math.floor(Date.now() / 1000) - 3600}`;

    await expect(
      controller.pajPayment(request(raw), timestamp, sign(timestamp)),
    ).rejects.toMatchObject({ status: 401 });
    expect(applyHook).not.toHaveBeenCalled();
  });

  it('refuses a delivery with no raw body to check', async () => {
    const timestamp = now();

    await expect(
      controller.pajPayment(request(), timestamp, sign(timestamp)),
    ).rejects.toMatchObject({ status: 401 });
  });
});
