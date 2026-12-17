import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { DbService } from './db.service';

describe('DbService', () => {
  let service: DbService;

  beforeEach(async () => {
    // compile() instantiates providers without running lifecycle hooks, so
    // onModuleInit never opens a Postgres pool. A stub ConfigService is all
    // DI needs to resolve DbService's ConfigService dependency.
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DbService,
        {
          provide: ConfigService,
          useValue: { getOrThrow: () => 'postgresql://localhost:5432/test' },
        },
      ],
    }).compile();

    service = module.get<DbService>(DbService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('withAdvisoryLocks', () => {
    const connect = (failOn?: string) => {
      const calls: string[] = [];
      const connection = {
        query: jest.fn((sql: string, [key]: [string]) => {
          const call = `${sql.includes('unlock') ? 'unlock' : 'lock'} ${key}`;
          calls.push(call);
          return call === `lock ${failOn}`
            ? Promise.reject(new Error('lock failed'))
            : Promise.resolve({ rows: [] });
        }),
        release: jest.fn(),
      };
      Object.assign(service, {
        pool: { connect: () => Promise.resolve(connection) },
      });
      return { calls, connection };
    };

    it('takes every key once, in one order, and gives them back in reverse', async () => {
      const { calls, connection } = connect();
      await expect(
        service.withAdvisoryLocks(['b', 'a', 'b'], () => Promise.resolve(7)),
      ).resolves.toBe(7);
      expect(calls).toEqual(['lock a', 'lock b', 'unlock b', 'unlock a']);
      expect(connection.release).toHaveBeenCalledTimes(1);
    });

    it('gives back what it took when a later key cannot be taken', async () => {
      const { calls, connection } = connect('c');
      const fn = jest.fn();
      await expect(
        service.withAdvisoryLocks(['c', 'a', 'b'], fn),
      ).rejects.toThrow('lock failed');
      expect(fn).not.toHaveBeenCalled();
      expect(calls).toEqual([
        'lock a',
        'lock b',
        'lock c',
        'unlock b',
        'unlock a',
      ]);
      expect(connection.release).toHaveBeenCalledTimes(1);
    });
  });

  it('runs after-commit callbacks only after a transaction commits', async () => {
    const tx = {};
    service.client = {
      transaction: (fn: (client: unknown) => Promise<unknown>) => fn(tx),
    } as never;
    const callback = jest.fn();

    await service.withTransaction(() => {
      service.afterCommit(callback);
      expect(callback).not.toHaveBeenCalled();
      return Promise.resolve();
    });

    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('discards after-commit callbacks when a transaction rolls back', async () => {
    const tx = {};
    service.client = {
      transaction: (fn: (client: unknown) => Promise<unknown>) => fn(tx),
    } as never;
    const callback = jest.fn();

    await expect(
      service.withTransaction(() => {
        service.afterCommit(callback);
        return Promise.reject(new Error('insert failed'));
      }),
    ).rejects.toThrow('insert failed');

    expect(callback).not.toHaveBeenCalled();
  });
});
