import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import type { EarnService } from '../earn/earn.service';
import type { FxQuoteProvider } from '../fx/fx-quote-provider.interface';
import type {
  PushMessage,
  PushSender,
} from '../notifications/push-sender.interface';
import type { CampaignDevice, CampaignRecipients } from './campaign-recipients';
import { CampaignSender } from './campaign-sender.service';

const CHRISTMAS_DAY = new Date('2026-12-25T08:00:00.000Z');
const NEW_YEARS_EVE = new Date('2026-12-31T17:00:00.000Z');
const FIRST_RATE_FRIDAY = new Date('2027-01-08T11:00:00.000Z');
const FIRST_EARN_NUDGE = new Date('2027-01-19T09:00:00.000Z');
const QUIET_HOUR = new Date('2026-12-22T15:00:00.000Z');

const DOLLAR = 1_000_000n;

function harness(
  opts: {
    env?: Record<string, unknown>;
    devices?: CampaignDevice[];
    balances?: Record<string, bigint>;
    earn?: { rate: number | null } | null;
    nairaPerUsd?: string | Error;
    deadTokens?: string[];
  } = {},
) {
  const env: Record<string, unknown> = {
    NODE_ENV: 'production',
    ...opts.env,
  };
  const config = { get: (key: string) => env[key] } as unknown as ConfigService;

  const sent: PushMessage[][] = [];
  const send = jest.fn((messages: PushMessage[]) => {
    sent.push(messages);
    return Promise.resolve({ invalidTokens: opts.deadTokens ?? [] });
  });
  const push: PushSender = { send };

  const forgotten: string[][] = [];
  const reachable = jest.fn(() =>
    Promise.resolve(
      opts.devices ?? [
        { token: 'tok-a1', userId: 'a', vault: 'vault-a' },
        { token: 'tok-a2', userId: 'a', vault: 'vault-a' },
        { token: 'tok-b', userId: 'b', vault: null },
      ],
    ),
  );
  const recipients: CampaignRecipients = {
    reachable,
    forget: jest.fn((tokens: string[]) => {
      forgotten.push(tokens);
      return Promise.resolve();
    }),
  };

  const claims = new Set<string>();
  const redis = {
    set: jest.fn((key: string) => {
      if (claims.has(key)) return Promise.resolve(null);
      claims.add(key);
      return Promise.resolve('OK');
    }),
  } as unknown as Redis;

  const earn = {
    offer: jest.fn(() =>
      Promise.resolve(opts.earn === undefined ? { rate: 0.0625 } : opts.earn),
    ),
    usdcBalances: jest.fn((vaults: string[]) =>
      Promise.resolve(
        new Map(vaults.map((v) => [v, opts.balances?.[v] ?? 0n] as const)),
      ),
    ),
  } as unknown as EarnService;

  const fx: FxQuoteProvider = {
    getQuote: jest.fn(() =>
      opts.nairaPerUsd instanceof Error
        ? Promise.reject(opts.nairaPerUsd)
        : Promise.resolve({
            ngnPerUsdc: opts.nairaPerUsd ?? '1530.25',
            source: 'test',
            quotedAt: new Date(),
          }),
    ),
  };

  const sender = new CampaignSender(config, recipients, push, redis, earn, fx);
  return { sender, sent, forgotten, send, reachable };
}

describe('CampaignSender', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('greets every reachable device on Christmas morning', async () => {
    const { sender, sent } = harness();
    await sender.tick(CHRISTMAS_DAY);

    expect(sent).toHaveLength(1);
    expect(sent[0].map((m) => m.token)).toEqual(['tok-a1', 'tok-a2', 'tok-b']);
    expect(sent[0][0]).toMatchObject({
      title: 'Merry Christmas from Prydd 🎄',
      data: { kind: 'campaign', reference: 'christmas-day-2026' },
    });
    expect(sent[0][0].data).not.toHaveProperty('screen');
    expect(sent[0][0].expiresAt).toEqual(new Date('2026-12-25T23:00:00.000Z'));
  });

  it('touches nothing in an hour with no campaign due', async () => {
    const { sender, send, reachable } = harness();
    await sender.tick(QUIET_HOUR);
    expect(reachable).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('sends nothing outside production unless switched on', async () => {
    const off = harness({ env: { NODE_ENV: 'development' } });
    await off.sender.tick(CHRISTMAS_DAY);
    expect(off.send).not.toHaveBeenCalled();

    const on = harness({
      env: { NODE_ENV: 'development', PUSH_CAMPAIGNS_ENABLED: true },
    });
    await on.sender.tick(CHRISTMAS_DAY);
    expect(on.send).toHaveBeenCalledTimes(1);
  });

  it('can be switched off in production', async () => {
    const { sender, send } = harness({
      env: { PUSH_CAMPAIGNS_ENABLED: false },
    });
    await sender.tick(CHRISTMAS_DAY);
    expect(send).not.toHaveBeenCalled();
  });

  it('sends a campaign once, whatever ticks again inside its window', async () => {
    const { sender, send } = harness();
    await sender.tick(CHRISTMAS_DAY);
    await sender.tick(new Date(CHRISTMAS_DAY.getTime() + 60 * 60_000));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not retry a send that failed after it was claimed', async () => {
    const { sender, send, reachable } = harness();
    reachable.mockRejectedValueOnce(new Error('db down'));
    await expect(sender.tick(CHRISTMAS_DAY)).resolves.toBeUndefined();
    await sender.tick(new Date(CHRISTMAS_DAY.getTime() + 60 * 60_000));
    expect(send).not.toHaveBeenCalled();
  });

  it('forgets devices the provider called dead', async () => {
    const { sender, forgotten } = harness({ deadTokens: ['tok-b'] });
    await sender.tick(CHRISTMAS_DAY);
    expect(forgotten).toEqual([['tok-b']]);
  });

  it('opens Earn from an Earn push and names the live rate', async () => {
    const { sender, sent } = harness({ earn: { rate: 0.0625 } });
    await sender.tick(NEW_YEARS_EVE);
    expect(sent[0][0]).toMatchObject({
      body: 'Put idle dollars into Earn tonight and start 2027 earning up to 6.25% a year.',
      data: {
        kind: 'campaign',
        reference: 'new-years-eve-2026',
        screen: 'earn',
      },
    });
  });

  it('holds an Earn push while Earn is not taking deposits', async () => {
    const { sender, send } = harness({ earn: null });
    await sender.tick(NEW_YEARS_EVE);
    expect(send).not.toHaveBeenCalled();
  });

  it('quotes the naira rate on Fridays, and skips it when no rate can be read', async () => {
    const quoted = harness({ nairaPerUsd: '1512.4' });
    await quoted.sender.tick(FIRST_RATE_FRIDAY);
    expect(quoted.sent[0][0]).toMatchObject({
      title: '$1 = ₦1,512.40 today',
      data: { reference: 'naira-rate-2027-01-08' },
    });

    const unread = harness({ nairaPerUsd: new Error('quote down') });
    await unread.sender.tick(FIRST_RATE_FRIDAY);
    expect(unread.send).not.toHaveBeenCalled();
  });

  it('nudges only people with at least ten idle dollars toward Earn', async () => {
    const { sender, sent } = harness({
      devices: [
        { token: 'rich-1', userId: 'rich', vault: 'vault-rich' },
        { token: 'rich-2', userId: 'rich', vault: 'vault-rich' },
        { token: 'poor', userId: 'poor', vault: 'vault-poor' },
        { token: 'edge', userId: 'edge', vault: 'vault-edge' },
        { token: 'none', userId: 'none', vault: null },
      ],
      balances: {
        'vault-rich': 250n * DOLLAR,
        'vault-poor': 9n * DOLLAR,
        'vault-edge': 10n * DOLLAR,
      },
    });
    await sender.tick(FIRST_EARN_NUDGE);
    expect(sent[0].map((m) => m.token)).toEqual(['rich-1', 'rich-2', 'edge']);
  });
});
