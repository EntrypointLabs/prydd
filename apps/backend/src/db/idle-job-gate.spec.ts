import type { DbService } from './db.service';
import { IdleJobGate, type JobPass } from './idle-job-gate';

const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 17, 22, 0);

function makeDb() {
  const usage = { lastUsedAt: undefined as number | undefined, counting: true };
  const db = {
    get lastUsedAt() {
      return usage.lastUsedAt;
    },
    withoutCountingUse: async <T>(work: () => Promise<T>) => {
      usage.counting = false;
      try {
        return await work();
      } finally {
        usage.counting = true;
      }
    },
  } as unknown as DbService;
  return { db, usage };
}

function pass(outcome: Partial<JobPass> = {}) {
  return jest
    .fn<Promise<JobPass>, []>()
    .mockResolvedValue({ acted: false, nextDueAt: null, ...outcome });
}

describe('IdleJobGate', () => {
  let now: number;
  let gate: IdleJobGate;
  let usage: ReturnType<typeof makeDb>['usage'];

  const at = (offset: number) => {
    now = START + offset;
  };

  beforeEach(() => {
    now = START;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const made = makeDb();
    usage = made.usage;
    gate = new IdleJobGate(made.db);
  });

  afterEach(() => jest.restoreAllMocks());

  it('runs every job for four minutes after the process starts', async () => {
    const job = pass();
    for (const offset of [0, MINUTE, 3.9 * MINUTE]) {
      at(offset);
      await gate.run('expiry', job);
    }
    expect(job).toHaveBeenCalledTimes(3);
  });

  it('skips a job with nothing due once nothing has used the database for four minutes', async () => {
    const job = pass();
    await gate.run('expiry', job);
    at(4 * MINUTE);
    await gate.run('expiry', job);
    at(30 * MINUTE);
    await gate.run('expiry', job);
    expect(job).toHaveBeenCalledTimes(1);
  });

  it('runs while the app uses the database, and for four minutes after', async () => {
    const job = pass();
    await gate.run('expiry', job);
    at(20 * MINUTE);
    usage.lastUsedAt = now;
    await gate.run('expiry', job);
    at(23.9 * MINUTE);
    await gate.run('expiry', job);
    at(24 * MINUTE);
    await gate.run('expiry', job);
    expect(job).toHaveBeenCalledTimes(3);
  });

  it('runs again when the work it reported falls due', async () => {
    const job = pass({ nextDueAt: new Date(START + 20 * MINUTE) });
    await gate.run('expiry', job);
    at(10 * MINUTE);
    await gate.run('expiry', job);
    expect(job).toHaveBeenCalledTimes(1);
    at(20 * MINUTE);
    await gate.run('expiry', job);
    expect(job).toHaveBeenCalledTimes(2);
  });

  it('runs on every tick while it reports work due now', async () => {
    const job = jest
      .fn<Promise<JobPass>, []>()
      .mockImplementation(() =>
        Promise.resolve({ acted: false, nextDueAt: new Date(now) }),
      );
    for (const offset of [0, 10, 10.5, 11].map((m) => m * MINUTE)) {
      at(offset);
      await gate.run('settlement', job);
    }
    expect(job).toHaveBeenCalledTimes(4);
  });

  it('runs every job for four minutes after any job acts', async () => {
    const expiry = pass({ acted: true });
    const retry = pass();
    await gate.run('retry', retry);
    at(10 * MINUTE);
    await gate.run('expiry', expiry);
    await gate.run('retry', retry);
    at(13.9 * MINUTE);
    await gate.run('retry', retry);
    expect(retry).toHaveBeenCalledTimes(3);
  });

  it('rethrows a failed pass and runs it again on its next tick', async () => {
    const job = pass();
    job.mockRejectedValueOnce(new Error('connection refused'));
    await expect(gate.run('expiry', job)).rejects.toThrow('connection refused');
    at(10 * MINUTE);
    await gate.run('expiry', job);
    at(10.5 * MINUTE);
    await gate.run('expiry', job);
    expect(job).toHaveBeenCalledTimes(2);
  });

  it('runs at least once an hour while idle', async () => {
    const job = pass();
    await gate.run('expiry', job);
    at(59 * MINUTE);
    await gate.run('expiry', job);
    expect(job).toHaveBeenCalledTimes(1);
    at(60 * MINUTE);
    await gate.run('expiry', job);
    expect(job).toHaveBeenCalledTimes(2);
  });

  it('keeps its own queries from counting as use of the database', async () => {
    let countedDuringPass: boolean | undefined;
    await gate.run('expiry', () => {
      countedDuringPass = usage.counting;
      return Promise.resolve({ acted: false, nextDueAt: null });
    });
    expect(countedDuringPass).toBe(false);
  });
});
