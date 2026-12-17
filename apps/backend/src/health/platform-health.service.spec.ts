import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import type { DbService } from '../db/db.service';
import type { PaycrestClient } from '../fiat/providers/paycrest/paycrest.client';
import type { SettlementAuthoritySigner } from '../settlement/settlement-authority.interface';
import type { PajClient } from '../settlement/providers/paj/paj.client';
import type { SolanaRpc } from '../solana/solana-rpc.interface';
import { PlatformHealthService } from './platform-health.service';

interface Opts {
  dbFails?: boolean;
  lamports?: bigint | 'fail';
  pajKey?: string;
  pajFails?: boolean;
  paycrest?: 'off' | 'up' | 'no-liquidity' | 'fail';
  stuck?: { direction: string; n: number }[];
  stuckFails?: boolean;
  lastUsedAt?: number;
}

function make(opts: Opts = {}) {
  const env: Record<string, string | undefined> = {
    PAJ_API_KEY: opts.pajKey ?? 'key',
  };
  const config = { get: (k: string) => env[k] } as unknown as ConfigService;
  const execute = opts.stuckFails
    ? jest.fn().mockRejectedValue(new Error('boom'))
    : jest.fn().mockResolvedValue({ rows: opts.stuck ?? [] });
  const ping = jest.fn<Promise<void>, []>(() =>
    opts.dbFails
      ? Promise.reject(new Error('db down'))
      : Promise.resolve(undefined),
  );
  const uncounted = { depth: 0, calls: [] as number[] };
  const usage = { lastUsedAt: opts.lastUsedAt };
  const db = {
    ping: () => {
      uncounted.calls.push(uncounted.depth);
      return ping();
    },
    client: { execute },
    get lastUsedAt() {
      return usage.lastUsedAt;
    },
    withoutCountingUse: async <T>(work: () => Promise<T>) => {
      uncounted.depth += 1;
      try {
        return await work();
      } finally {
        uncounted.depth -= 1;
      }
    },
  } as unknown as DbService;
  const redis = {
    ping: jest.fn().mockResolvedValue('PONG'),
  } as unknown as Redis;
  const lamports = opts.lamports ?? 1_000_000_000n;
  const solana = {
    getSolBalance:
      lamports === 'fail'
        ? jest.fn().mockRejectedValue(new Error('rpc down'))
        : jest.fn().mockResolvedValue(lamports),
  } as unknown as SolanaRpc;
  const authority = { address: 'FeePayer1111' } as SettlementAuthoritySigner;
  const getRates = opts.pajFails
    ? jest.fn().mockRejectedValue(new Error('paj down'))
    : jest.fn().mockResolvedValue({});
  const paj = { getRates } as unknown as PajClient;
  const mode = opts.paycrest ?? 'up';
  const paycrest = {
    configured: () => mode !== 'off',
    sellRate:
      mode === 'fail'
        ? jest.fn().mockRejectedValue(new Error('504'))
        : jest
            .fn()
            .mockResolvedValue(
              mode === 'up' ? { rate: '1430', providerIds: ['p'] } : null,
            ),
  } as unknown as PaycrestClient;
  const service = new PlatformHealthService(
    config,
    db,
    redis,
    solana,
    authority,
    paj,
    paycrest,
  );
  return { service, getRates, execute, ping, usage, uncounted };
}

describe('PlatformHealthService', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  it('reports every component up when everything answers', async () => {
    const { service } = make();
    const { components } = await service.report();
    expect(Object.values(components).map((c) => c.status)).toEqual(
      Array(7).fill('up'),
    );
  });

  it('marks the api down when Postgres stops answering', async () => {
    const { components } = await make({ dbFails: true }).service.report();
    expect(components.api).toEqual({
      status: 'down',
      reason: 'database not answering',
    });
  });

  it('flags a fee payer under its floor, since every bank send then fails', async () => {
    const { components } = await make({ lamports: 1_000n }).service.report();
    expect(components['fee-payer'].status).toBe('degraded');
    expect(components['solana-rpc'].status).toBe('up');
  });

  it('marks both RPC and fee payer down when the balance cannot be read', async () => {
    const { components } = await make({ lamports: 'fail' }).service.report();
    expect(components['solana-rpc'].status).toBe('down');
    expect(components['fee-payer'].status).toBe('down');
  });

  it('reports an unconfigured provider as off rather than down', async () => {
    const { service, getRates } = make({ pajKey: '', paycrest: 'off' });
    const { components } = await service.report();
    expect(components.paj.status).toBe('off');
    expect(components.paycrest.status).toBe('off');
    expect(getRates).not.toHaveBeenCalled();
  });

  it('separates a Paycrest outage from Paycrest having no liquidity', async () => {
    const down = await make({ paycrest: 'fail' }).service.report();
    const dry = await make({ paycrest: 'no-liquidity' }).service.report();
    expect(down.components.paycrest.status).toBe('down');
    expect(dry.components.paycrest.status).toBe('degraded');
  });

  it('degrades deposits and withdrawals separately by stuck orders', async () => {
    const { components } = await make({
      stuck: [{ direction: 'receive', n: 2 }],
    }).service.report();
    expect(components.deposits).toEqual({
      status: 'degraded',
      reason: '2 orders unfinished after 30 minutes',
    });
    expect(components.withdrawals.status).toBe('up');
  });

  it('marks ramp components down when the order table cannot be read', async () => {
    const { components } = await make({ stuckFails: true }).service.report();
    expect(components.deposits.status).toBe('down');
    expect(components.withdrawals.status).toBe('down');
  });

  it('serves repeated polls from one run so partners are not hammered', async () => {
    const { service, getRates } = make();
    await service.report(1_000);
    await service.report(30_000);
    expect(getRates).toHaveBeenCalledTimes(1);
    await service.report(62_000);
    expect(getRates).toHaveBeenCalledTimes(2);
  });

  describe('on a database that sleeps when idle', () => {
    const MINUTE = 60_000;

    it('reuses the last good result instead of waking an idle database', async () => {
      const { service, ping, execute } = make({
        lastUsedAt: 0,
        stuck: [{ direction: 'send', n: 1 }],
      });
      await service.report(10 * MINUTE);
      const { components } = await service.report(20 * MINUTE);
      expect(ping).toHaveBeenCalledTimes(1);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(components.withdrawals.status).toBe('degraded');
      expect(components.api.status).toBe('up');
    });

    it('checks again while the app is using the database', async () => {
      const { service, ping, usage } = make({ lastUsedAt: 0 });
      await service.report(10 * MINUTE);
      usage.lastUsedAt = 19 * MINUTE;
      await service.report(20 * MINUTE);
      expect(ping).toHaveBeenCalledTimes(2);
    });

    it('stops once the app has been idle for four minutes', async () => {
      const { service, ping } = make({ lastUsedAt: 0 });
      await service.report(MINUTE);
      await service.report(3 * MINUTE);
      await service.report(5 * MINUTE);
      expect(ping).toHaveBeenCalledTimes(2);
    });

    it('keeps checking a database that failed, so a recovery shows', async () => {
      const { service, ping } = make({ lastUsedAt: 0, dbFails: true });
      await service.report(10 * MINUTE);
      const { components } = await service.report(20 * MINUTE);
      expect(ping).toHaveBeenCalledTimes(2);
      expect(components.api.status).toBe('down');
    });

    it('keeps checking when the order table could not be read', async () => {
      const { service, execute } = make({ lastUsedAt: 0, stuckFails: true });
      await service.report(10 * MINUTE);
      await service.report(20 * MINUTE);
      expect(execute).toHaveBeenCalledTimes(2);
    });

    it('never counts its own queries as use', async () => {
      const { service, uncounted } = make({ lastUsedAt: 0 });
      await service.report(10 * MINUTE);
      expect(uncounted.calls).toEqual([1]);
    });
  });
});
