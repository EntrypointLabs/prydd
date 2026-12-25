import type { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import {
  PajClient,
  PajRequestError,
  isPajRefusal,
  usdcConversion,
} from './paj.client';

const SECRET = 'whsec_test';

function makeClient(overrides: Record<string, unknown> = {}): PajClient {
  const values: Record<string, unknown> = {
    PAJ_API_KEY: 'key_test',
    PAJ_API_BASE: 'https://api.paj.test',
    PAJ_WEBHOOK_SECRET: SECRET,
    ...overrides,
  };
  return new PajClient({
    get: (key: string) => values[key],
    getOrThrow: (key: string) => values[key],
  } as unknown as ConfigService);
}

function sign(timestamp: string, body: Buffer, secret = SECRET): string {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex')}`;
}

describe('PajClient', () => {
  const body = Buffer.from('{"id":"tx_1","status":"COMPLETED"}');
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  describe('verifyWebhookSignature', () => {
    it('accepts a digest over timestamp.body', () => {
      expect(() =>
        makeClient().verifyWebhookSignature(
          body,
          '1788224623',
          sign('1788224623', body),
        ),
      ).not.toThrow();
    });

    it('rejects a body that changed after signing', () => {
      expect(() =>
        makeClient().verifyWebhookSignature(
          Buffer.from('{"id":"tx_1","status":"ERROR"}'),
          '1788224623',
          sign('1788224623', body),
        ),
      ).toThrow('invalid webhook signature');
    });

    it('rejects a timestamp that was moved forward', () => {
      expect(() =>
        makeClient().verifyWebhookSignature(
          body,
          '1788229999',
          sign('1788224623', body),
        ),
      ).toThrow('invalid webhook signature');
    });

    it('rejects a delivery with no signature headers', () => {
      expect(() =>
        makeClient().verifyWebhookSignature(body, undefined, undefined),
      ).toThrow('invalid webhook signature');
    });

    it('refuses to verify with an empty secret', () => {
      expect(() =>
        makeClient({ PAJ_WEBHOOK_SECRET: '' }).verifyWebhookSignature(
          body,
          '1788224623',
          sign('1788224623', body, ''),
        ),
      ).toThrow('not configured');
    });
  });

  it('sends the business key and parses rates', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          onRampRate: { rate: 1397.72, createdAt: '2026-11-10T15:41:49.258Z' },
          offRampRate: { rate: 1376.08, createdAt: '2026-11-10T15:34:47.671Z' },
        }),
    });

    const rates = await makeClient().getRates();

    expect(rates.offRampRate.rate).toBe(1376.08);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.paj.test/pub/v2/rate?currency=NGN');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe(
      'key_test',
    );
  });

  it('rejects a rate that looks like a reciprocal', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          onRampRate: { rate: 0.0007, createdAt: 'x' },
          offRampRate: { rate: 0.0007, createdAt: 'x' },
        }),
    });
    await expect(makeClient().getRates()).rejects.toThrow();
  });

  it('surfaces validation messages from a failed registration', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      json: () =>
        Promise.resolve({
          message: ['bankCode must be a string', 'bad account'],
        }),
    });

    const failure = makeClient().registerBankAccount({
      bankCode: '',
      accountNumber: '0123456789',
    });

    await expect(failure).rejects.toBeInstanceOf(PajRequestError);
    await expect(failure).rejects.toThrow(
      'bankCode must be a string, bad account',
    );
  });

  describe('virtual accounts', () => {
    const account = {
      externalUserId: 'ext_ada',
      accountNumber: '9876543210',
      accountName: 'JIT/ADA OBI',
      bankName: 'Nombank MFB',
      currency: 'NGN',
      status: 'ENABLED',
      balance: 4950,
      availableBalance: 4950,
      withdrawalFee: 25,
      createdAt: '2026-12-15T09:12:44.000Z',
    };

    it('opens the account under the customer path', async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(account),
      });

      await expect(makeClient().openVirtualAccount('ext/ada')).resolves.toEqual(
        account,
      );
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(
        'https://api.paj.test/pub/v2/customers/ext%2Fada/virtual-account',
      );
      expect(init.method).toBe('POST');
      expect(init.body).toBe('{}');
    });

    it('opens and changes an account with the vault its dollars go to', async () => {
      const conversion = usdcConversion('VaultAda111');
      fetchMock.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ ...account, conversion }),
      });
      const client = makeClient();

      await expect(
        client.openVirtualAccount('ext_ada', conversion),
      ).resolves.toMatchObject({ conversion });
      await client.setVirtualAccountConversion('ext_ada', conversion);
      await client.setVirtualAccountConversion('ext_ada', { enabled: false });

      const sent = (
        fetchMock.mock.calls as [string, { method: string; body: string }][]
      ).map(([url, { method, body }]) => [
        method,
        url.replace('https://api.paj.test', ''),
        JSON.parse(body) as unknown,
      ]);
      const path = '/pub/v2/customers/ext_ada/virtual-account';
      const on = {
        conversion: {
          enabled: true,
          chain: 'SOLANA',
          mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
          recipient: 'VaultAda111',
        },
      };
      expect(sent).toEqual([
        ['POST', path, on],
        ['PUT', path, on],
        ['PUT', path, { conversion: { enabled: false } }],
      ]);
    });

    it('withdraws to a bank account under the key it was given', async () => {
      const withdrawal = {
        id: 'tx_9',
        type: 'DEBIT',
        status: 'PENDING',
        amount: 4925,
        fee: 25,
        currency: 'NGN',
        time: '2026-12-25T10:00:00.000Z',
      };
      fetchMock.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(withdrawal),
      });
      const input = {
        amount: 4925,
        bankCode: '000013',
        accountNumber: '0123456789',
        narration: 'Prydd naira to dollars',
        idempotencyKey: 'conv_1',
      };

      await expect(
        makeClient().withdrawFromVirtualAccount('ext_ada', input),
      ).resolves.toMatchObject({ id: 'tx_9', status: 'PENDING' });
      const [url, init] = fetchMock.mock.calls[0] as [
        string,
        { method: string; body: string },
      ];
      expect(url).toBe(
        'https://api.paj.test/pub/v2/customers/ext_ada/virtual-account/withdrawals',
      );
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body)).toEqual(input);
    });

    it.each([
      [400, true],
      [403, true],
      [404, true],
      [408, false],
      [409, false],
      [429, false],
      [500, false],
      [503, false],
    ])('reads a %i as a final refusal: %s', (status, refused) => {
      expect(isPajRefusal(new PajRequestError(status, 'x'))).toBe(refused);
      expect(isPajRefusal(new Error('timeout'))).toBe(false);
    });

    it('keeps a 409 as an error the caller can tell apart', async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 409,
        json: () => Promise.resolve({ message: 'still opening' }),
      });

      await expect(
        makeClient().openVirtualAccount('ext_ada'),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('reads a missing or closed account as null', async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 404,
        json: () => Promise.resolve({}),
      });

      await expect(
        makeClient().getVirtualAccount('ext_ada'),
      ).resolves.toBeNull();
    });

    it('lists transactions by page and size', async () => {
      const page = {
        data: [
          {
            id: 'tx_1',
            type: 'CREDIT',
            status: 'SUCCESSFUL',
            amount: 5000,
            fee: 50,
            currency: 'NGN',
            counterparty: { accountName: 'JOHN DOE', bankName: 'GTBank' },
            narration: 'rent',
            conversionStatus: 'COMPLETED',
            onrampOrderId: 'onramp_1',
            time: '2026-12-14T11:02:31.000Z',
          },
        ],
        total: 1,
        page: 2,
        size: 30,
      };
      fetchMock.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(page),
      });

      const list = await makeClient().listVirtualAccountTransactions(
        'ext_ada',
        {
          page: 2,
          size: 30,
          from: new Date('2026-12-01T00:00:00.000Z'),
          to: new Date('2026-12-22T10:00:00.000Z'),
        },
      );

      expect(list.data[0]).toMatchObject({
        id: 'tx_1',
        amount: 5000,
        conversionStatus: 'COMPLETED',
        onrampOrderId: 'onramp_1',
      });
      const [listUrl] = fetchMock.mock.calls[0] as [string];
      expect(listUrl).toBe(
        'https://api.paj.test/pub/v2/customers/ext_ada/virtual-account/transactions?page=2&size=30&from=2026-12-01T00%3A00%3A00.000Z&to=2026-12-22T10%3A00%3A00.000Z',
      );
    });
  });

  it('never calls PAJ without a key', async () => {
    await expect(makeClient({ PAJ_API_KEY: '' }).getRates()).rejects.toThrow(
      'PAJ_API_KEY is not configured',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
