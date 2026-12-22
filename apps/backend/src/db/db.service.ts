import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import * as schema from './schema';

const PING_TIMEOUT_MS = 5000;

/**
 * Neon suspends a database after five minutes without a query. A background
 * check that runs only within four minutes of the app's own use never wakes
 * it, and keeps it up at most four minutes longer than the app alone would.
 */
export const DB_IN_USE_MS = 4 * 60_000;

/**
 * The query surface shared by the pooled client and a transaction handle, so a
 * service method can run either standalone or inside a caller's transaction by
 * taking one of these. A transaction handle satisfies it structurally.
 */
export type DbExecutor = Pick<
  NodePgDatabase<typeof schema>,
  'select' | 'insert' | 'update' | 'delete'
>;

@Injectable()
export class DbService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DbService.name);
  private pool: Pool;
  private pooledClient: NodePgDatabase<typeof schema>;
  private readonly connectionScope = new AsyncLocalStorage<{
    client: NodePgDatabase<typeof schema>;
    active: boolean;
    afterCommit?: Array<() => void>;
  }>();
  private readonly uncountedScope = new AsyncLocalStorage<true>();
  private lastRequestAt?: number;

  /**
   * When anything outside `withoutCountingUse` last asked the pool for a
   * connection, whether or not it got one. Undefined until the first request.
   */
  get lastUsedAt(): number | undefined {
    return this.lastRequestAt;
  }

  get client(): NodePgDatabase<typeof schema> {
    const scope = this.connectionScope.getStore();
    return scope?.active ? scope.client : this.pooledClient;
  }

  set client(client: NodePgDatabase<typeof schema>) {
    this.pooledClient = client;
  }

  constructor(private config: ConfigService) {}

  async onModuleInit() {
    this.pool = new Pool({
      connectionString: this.config.getOrThrow('DATABASE_URL'),
      max: this.config.get<number>('DB_POOL_MAX') ?? 10,
      connectionTimeoutMillis:
        this.config.get<number>('DB_CONNECTION_TIMEOUT_MS') ?? 5000,
      idleTimeoutMillis: this.config.get<number>('DB_IDLE_TIMEOUT_MS') ?? 30000,
    });
    // An idle client dropped by the server emits here; unhandled, it is an
    // uncaught exception that takes the process down.
    this.pool.on('error', (err: Error) => {
      this.logger.error(`db.pool.error message=${err.message}`);
    });
    this.countConnectionRequests(this.pool);

    this.client = drizzle(this.pool, { schema });

    await this.ping(PING_TIMEOUT_MS);
    this.logger.log('Database connected');
  }

  async onModuleDestroy() {
    await this.pool.end();
  }

  /** Round-trips SELECT 1, rejecting if the database does not answer in time. */
  async ping(timeoutMs = PING_TIMEOUT_MS): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`database ping timed out after ${timeoutMs}ms`)),
        timeoutMs,
      );
    });
    try {
      await Promise.race([this.pool.query('SELECT 1'), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Runs `work` without its queries moving `lastUsedAt`, so a monitor that
   * checks only while the database is in use cannot keep it awake by itself.
   */
  withoutCountingUse<T>(work: () => Promise<T>): Promise<T> {
    return this.uncountedScope.run(true, work);
  }

  /**
   * `pool.query` and drizzle's transactions both reach the pool through
   * `connect`, and so does a request that then fails to connect.
   */
  private countConnectionRequests(pool: Pool): void {
    const connect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;
    pool.connect = ((...args: unknown[]) => {
      if (!this.uncountedScope.getStore()) this.lastRequestAt = Date.now();
      return connect(...args);
    }) as Pool['connect'];
  }

  /** Share one transaction across services using this DbService. */
  async withTransaction<T>(fn: () => Promise<T>): Promise<T> {
    const parentScope = this.connectionScope.getStore();
    const afterCommit: Array<() => void> = [];
    const result = await this.client.transaction(async (tx) => {
      const scope = {
        client: tx as NodePgDatabase<typeof schema>,
        active: true,
        afterCommit,
      };
      try {
        return await this.connectionScope.run(scope, fn);
      } finally {
        scope.active = false;
      }
    });
    if (parentScope?.active && parentScope.afterCommit) {
      // A nested transaction is a savepoint. Its callbacks must wait for the
      // outer transaction too, and are only promoted after the savepoint
      // itself commits successfully.
      parentScope.afterCommit.push(...afterCommit);
    } else {
      for (const callback of afterCommit) callback();
    }
    return result;
  }

  /**
   * Run a synchronous side effect after the surrounding transaction commits.
   * Outside a transaction it runs immediately. Metrics use this so a rolled
   * back database transition cannot be counted as durable state.
   */
  afterCommit(callback: () => void): void {
    const scope = this.connectionScope.getStore();
    if (scope?.active && scope.afterCommit) {
      scope.afterCommit.push(callback);
      return;
    }
    callback();
  }

  /**
   * Runs `fn` while holding a Postgres advisory lock on `key`, serialising
   * callers across every process sharing this database.
   *
   * Held on one checked-out connection for the whole call rather than through
   * `client`, which takes a fresh connection per statement: a session lock
   * taken on one connection and released on another is not a lock at all.
   *
   * `key` is hashed to the bigint the lock space uses. A collision between two
   * unrelated keys costs one caller a wait, never correctness.
   */
  async withAdvisoryLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const connection = await this.pool.connect();
    try {
      await connection.query(
        'SELECT pg_advisory_lock(hashtextextended($1, 0))',
        [key],
      );
      return await this.runLocked(connection, [key], fn);
    } finally {
      connection.release();
    }
  }

  /**
   * `withAdvisoryLock` over several keys, all held on one connection. They
   * are taken in one fixed order, so two callers sharing some keys queue
   * rather than each holding what the other waits for.
   */
  async withAdvisoryLocks<T>(keys: string[], fn: () => Promise<T>): Promise<T> {
    const ordered = [...new Set(keys)].sort();
    const connection = await this.pool.connect();
    const held: string[] = [];
    try {
      for (const key of ordered) {
        await connection.query(
          'SELECT pg_advisory_lock(hashtextextended($1, 0))',
          [key],
        );
        held.push(key);
      }
      return await this.runLocked(connection, held, fn);
    } catch (error) {
      // Taking a later key failed, so runLocked never released the earlier.
      if (held.length < ordered.length)
        for (const key of held.reverse())
          await connection.query(
            'SELECT pg_advisory_unlock(hashtextextended($1, 0))',
            [key],
          );
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * Like `withAdvisoryLock`, but runs nothing and returns false when another
   * caller holds the lock: for work that only needs doing once.
   */
  async tryAdvisoryLock(
    key: string,
    fn: () => Promise<void>,
  ): Promise<boolean> {
    const connection = await this.pool.connect();
    try {
      const { rows } = await connection.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked',
        [key],
      );
      if (!rows[0]?.locked) return false;
      await this.runLocked(connection, [key], fn);
      return true;
    } finally {
      connection.release();
    }
  }

  private async runLocked<T>(
    connection: PoolClient,
    keys: string[],
    fn: () => Promise<T>,
  ): Promise<T> {
    const scope = { client: drizzle(connection, { schema }), active: true };
    try {
      // Every service reached by fn uses this connection too. Waiters may
      // fill the pool without preventing the holder from making progress.
      return await this.connectionScope.run(scope, fn);
    } finally {
      // Detached work must return to the pool after the lock is released.
      scope.active = false;
      for (const key of [...keys].reverse())
        await connection.query(
          'SELECT pg_advisory_unlock(hashtextextended($1, 0))',
          [key],
        );
    }
  }
}
