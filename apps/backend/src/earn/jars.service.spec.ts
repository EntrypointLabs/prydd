import type { EarnService } from './earn.service';
import type { Jar, JarMoveRow, JarRecords } from './jar-records';
import { JarsService } from './jars.service';

const ID = '6f1e1c1e-7a52-4a8e-9a39-2b8a4a1f0c11';
const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

function setup(keepUntil: string | null, moves: Partial<JarMoveRow>[] = []) {
  const jar: Jar = {
    id: ID,
    userId: 'a',
    name: 'Rent',
    art: 'rent',
    targetMinor: '500000000',
    keepUntil,
    provider: 'jupiter',
    mint: 'mint',
    createdAt: new Date(0),
    closedAt: null,
  };
  const rows: JarMoveRow[] = moves.map((m) => ({
    jarId: ID,
    signature: 's',
    action: 'deposit',
    status: 'confirmed',
    cashDeltaRaw: '-10000000',
    shareDeltaRaw: '5000000',
    penaltyRaw: null,
    confirmedAt: new Date(0),
    createdAt: new Date(0),
    ...m,
  }));
  const records = {
    open: jest.fn().mockResolvedValue([jar]),
    find: jest.fn((userId: string) =>
      Promise.resolve(userId === 'a' ? jar : null),
    ),
    create: jest.fn((userId: string, j: Omit<Jar, 'id'>) =>
      Promise.resolve({ ...jar, ...j, userId }),
    ),
    update: jest.fn((_u: string, _id: string, change: Partial<Jar>) => {
      Object.assign(jar, change);
      return Promise.resolve(jar);
    }),
    close: jest.fn().mockResolvedValue(true),
    moves: jest.fn().mockResolvedValue(rows),
    allMoves: jest.fn().mockResolvedValue(rows),
  };
  const earn = {
    jarMarket: jest.fn().mockResolvedValue({
      price: { numerator: 2n, denominator: 1n },
      apy: 4.1,
      depositable: 25_000_000n,
      depositsOpen: true,
      withdrawalsOpen: true,
    }),
  };
  return {
    service: new JarsService(
      records as unknown as JarRecords,
      earn as unknown as EarnService,
    ),
    records,
    jar,
  };
}

describe('JarsService', () => {
  it('values each Jar at the lending rate and totals them', async () => {
    const { service } = setup(null, [{}]);
    const list = await service.list('a');
    expect(list.totalMinor).toBe('10000000');
    expect(list.jars[0]).toMatchObject({
      valueMinor: '10000000',
      earnedMinor: '0',
      kept: false,
    });
  });

  it('only lets a kept date move later, never earlier or away', async () => {
    const { service } = setup(day(30));
    await expect(
      service.update('a', ID, { keepUntil: day(10) }),
    ).rejects.toMatchObject({ response: { code: 'JAR_KEPT' } });
    await expect(
      service.update('a', ID, { keepUntil: null }),
    ).rejects.toMatchObject({ response: { code: 'JAR_KEPT' } });
    await expect(
      service.update('a', ID, { keepUntil: day(60) }),
    ).resolves.toMatchObject({ keepUntil: day(60) });
  });

  it('refuses a date in the past or too far ahead', async () => {
    const { service } = setup(null);
    for (const keepUntil of [day(0), day(-1), day(5 * 366 + 2)])
      await expect(
        service.create('a', { name: 'Trip', art: 'travel', keepUntil }),
      ).rejects.toMatchObject({ response: { code: 'JAR_KEEP_UNTIL_INVALID' } });
  });

  it('closes only an empty Jar with nothing in flight', async () => {
    await expect(
      setup(null, [{}]).service.close('a', ID),
    ).rejects.toMatchObject({ response: { code: 'JAR_NOT_EMPTY' } });
    await expect(
      setup(null, [
        {},
        {
          action: 'redeem',
          cashDeltaRaw: '10000000',
          shareDeltaRaw: '-5000000',
        },
        { status: 'pending', shareDeltaRaw: null },
      ]).service.close('a', ID),
    ).rejects.toMatchObject({ response: { code: 'JAR_NOT_EMPTY' } });
    const { service, records } = setup(null, [
      {},
      { action: 'redeem', cashDeltaRaw: '10000000', shareDeltaRaw: '-5000000' },
    ]);
    await service.close('a', ID);
    expect(records.close).toHaveBeenCalledWith('a', ID);
    records.close.mockResolvedValue(false);
    await expect(service.close('a', ID)).rejects.toMatchObject({
      response: { code: 'JAR_NOT_EMPTY' },
    });
  });

  it("does not show another Consumer's Jar", async () => {
    await expect(setup(null).service.get('b', ID)).rejects.toThrow(
      'No such jar',
    );
  });
});
