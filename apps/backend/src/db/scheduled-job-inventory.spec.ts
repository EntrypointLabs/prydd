import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  SCHEDULE_CRON_OPTIONS,
  SCHEDULE_INTERVAL_OPTIONS,
  SCHEDULER_TYPE,
} from '@nestjs/schedule/dist/schedule.constants';

import { applyAppModuleTestEnv } from '../app.module.test-env';
import { REDIS_CLIENT } from '../redis/redis.constants';

/**
 * Every scheduled job the backend runs, and why it cannot keep an idle
 * database awake.
 *
 * Neon suspends the database after five minutes without a query and bills
 * every minute it is up, so one job querying more often than that keeps it up
 * around the clock. A job is either gated by IdleJobGate, never queries the
 * database in production, or runs hourly or less often. A job in none of the
 * lists fails the build until somebody decides which it is.
 */

/** Frequent, so each one runs its pass through IdleJobGate. */
const GATED: readonly string[] = [
  'PaymentIntentService.scheduledExpireStale',
  'PaymentActivityService.scheduledRepairMissingPayments',
  'WebhookRetryService.scheduledTick',
  'SettlementConfirmationService.scheduledReconcileSettling',
  'OfframpReconcilerService.scheduledTick',
  'ScheduledTransfersRunner.tick',
];

/** Frequent, but with no database query in production. Grouped by why. */
const NO_DATABASE_IN_PRODUCTION: readonly string[] = [
  // Reads the fee payer's SOL balance from the RPC.
  'FeePayerWatchService.tick',
  // Sandbox simulators and sweeps, which return before querying in production.
  'UnifiedFiatWorker.tick',
  'BankNotificationRequeryService.tick',
  'NairaAccountsService.scheduledSweepStale',
  'NairaTransfersService.scheduledSweepStale',
];

/** At most once an hour, so at most one wake an hour between them. */
const HOURLY_OR_SLOWER: readonly string[] = [
  'AccountChangeWatcher.tick',
  'RentReclaimService.tick',
  'FiatService.recheckOpenOrders',
  'SignupReaper.tick',
  'PostgresCapacityCounter.scheduledPurgeExpired',
  'EarnSnapshotJob.tick',
  // Queries only in an hour with a campaign due.
  'CampaignSender.tick',
  'NamedAccountsService.scheduledCatchUp',
];

interface ScheduledJob {
  job: string;
  cadence: string;
  source: string;
}

async function discoverScheduledJobs(): Promise<ScheduledJob[]> {
  applyAppModuleTestEnv();
  const { AppModule } =
    jest.requireActual<typeof import('../app.module')>('../app.module');

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule, DiscoveryModule],
  })
    .overrideProvider(REDIS_CLIENT)
    .useValue({ quit: jest.fn().mockResolvedValue('OK') })
    .compile();

  const jobs: ScheduledJob[] = [];
  for (const wrapper of moduleRef.get(DiscoveryService).getProviders()) {
    const provider = wrapper.metatype as
      | (new (...args: never[]) => unknown)
      | undefined;
    if (typeof provider !== 'function' || !provider.prototype) continue;
    const prototype = provider.prototype as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(prototype)) {
      if (name === 'constructor') continue;
      const handler: unknown = Object.getOwnPropertyDescriptor(
        prototype,
        name,
      )?.value;
      if (typeof handler !== 'function') continue;
      if (Reflect.getMetadata(SCHEDULER_TYPE, handler) === undefined) continue;
      const cron = Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, handler) as
        | { cronTime: unknown }
        | undefined;
      const interval = Reflect.getMetadata(
        SCHEDULE_INTERVAL_OPTIONS,
        handler,
      ) as { timeout: number } | undefined;
      jobs.push({
        job: `${provider.name}.${name}`,
        cadence: cron
          ? `cron ${String(cron.cronTime)}`
          : `every ${interval?.timeout}ms`,
        source: String(handler),
      });
    }
  }
  return jobs;
}

/**
 * A cron fires at most hourly when its seconds field (six-field form) and its
 * minutes field each name a single value.
 */
function atMostHourly(cadence: string): boolean {
  if (!cadence.startsWith('cron ')) return false;
  const fields = cadence.slice('cron '.length).trim().split(/\s+/);
  const fixed = fields.length === 6 ? fields.slice(0, 2) : fields.slice(0, 1);
  return fixed.every((field) => /^\d+$/.test(field));
}

function atLeastEveryMinute(cadence: string): boolean {
  if (cadence.startsWith('every ')) {
    return Number(cadence.slice('every '.length, -'ms'.length)) <= 60_000;
  }
  const fields = cadence.slice('cron '.length).trim().split(/\s+/);
  const fromMinutes = fields.length === 6 ? fields.slice(1) : fields;
  return fromMinutes.every((field) => field === '*' || field === '*/1');
}

describe('scheduled job inventory', () => {
  let jobs: ScheduledJob[];

  beforeAll(async () => {
    jobs = await discoverScheduledJobs();
  });

  it('places every scheduled job in exactly one list', () => {
    const decided = [
      ...GATED,
      ...NO_DATABASE_IN_PRODUCTION,
      ...HOURLY_OR_SLOWER,
    ].sort();
    expect(new Set(decided).size).toBe(decided.length);
    // A job in no list is one nobody decided about. If it can query the
    // database more often than hourly, run its pass through IdleJobGate.
    expect(jobs.map((j) => j.job).sort()).toEqual(decided);
  });

  it('runs every gated job through IdleJobGate', () => {
    const ungated = jobs
      .filter((j) => GATED.includes(j.job) && !j.source.includes('idle.run('))
      .map((j) => j.job);
    expect(ungated).toEqual([]);
  });

  it('ticks every gated job at least once a minute', () => {
    // The gate lets a job run for four minutes after new work arrives. A job
    // that ticks less often can miss that window and wait for its hourly run.
    const tooRare = jobs
      .filter((j) => GATED.includes(j.job) && !atLeastEveryMinute(j.cadence))
      .map((j) => `${j.job} ${j.cadence}`);
    expect(tooRare).toEqual([]);
  });

  it('runs the hourly list no more than hourly', () => {
    const tooOften = jobs
      .filter(
        (j) => HOURLY_OR_SLOWER.includes(j.job) && !atMostHourly(j.cadence),
      )
      .map((j) => `${j.job} ${j.cadence}`);
    expect(tooOften).toEqual([]);
  });
});
