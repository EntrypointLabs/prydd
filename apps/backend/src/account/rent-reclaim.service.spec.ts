import { Keypair } from '@solana/web3.js';

import type { DbService } from '../db/db.service';
import type {
  ProvisioningChain,
  SquadsAccountRow,
  SquadsAccountStore,
} from './account.interface';
import type { RentReclaimChain } from './rent-reclaim.chain';
import { RentReclaimService } from './rent-reclaim.service';

const NOW = new Date('2026-12-16T12:00:00Z');
const DAY = 24n * 60n * 60n;
const SECONDS = BigInt(NOW.getTime() / 1000);
const collector = Keypair.generate().publicKey;
const settings = Keypair.generate().publicKey;

const finished = (transactionIndex: bigint, age = 2n * DAY) => ({
  settings,
  transactionIndex,
  transaction: Keypair.generate().publicKey,
  rentCollector: collector,
  finishedAt: SECONDS - age,
});

function setUp({
  proposals = [finished(1n)],
  account = {},
  recovery = [] as { settingsAddress: string; changeIndex: string }[],
  transactionMissing = false,
  provisioned = true,
  readSettings = () => Promise.resolve({ timeLockSeconds: 60 }),
  submit = jest.fn().mockResolvedValue('signature'),
} = {}) {
  const compile = jest.fn(({ instructions }: { instructions: unknown[] }) =>
    Promise.resolve({ unsignedTxBase64: String(instructions.length) }),
  );
  const chain = {
    rentPayer: collector.toBase58(),
    compile,
    submit,
    readSettings,
    policyExists: () => Promise.resolve(provisioned),
  } as unknown as ProvisioningChain;
  const store = {
    listAll: () =>
      Promise.resolve([
        {
          settingsAddress: settings.toBase58(),
          ...account,
        } as SquadsAccountRow,
      ]),
  } as unknown as SquadsAccountStore;
  const query = {
    from: () => query,
    innerJoin: () => query,
    where: () => Promise.resolve(recovery),
  };
  const db = { client: { select: () => query } } as unknown as DbService;
  const records: RentReclaimChain = {
    finishedProposals: () => Promise.resolve(proposals),
    transactionRentCollectors: (transactions) =>
      Promise.resolve(
        transactions.map(() => (transactionMissing ? null : collector)),
      ),
  };
  return {
    service: new RentReclaimService(db, store, chain, records),
    compile,
    submit,
  };
}

describe('RentReclaimService', () => {
  it('closes changes that finished more than a day ago', async () => {
    const { service, submit } = setUp({
      proposals: [finished(1n), finished(2n)],
    });

    await expect(service.reclaim(NOW)).resolves.toBe(2);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('leaves a change that has only just finished', async () => {
    const { service, submit } = setUp({ proposals: [finished(1n, DAY / 2n)] });

    await expect(service.reclaim(NOW)).resolves.toBe(0);
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([
    'pendingApprovalChangeIndex',
    'pendingPrimaryChangeIndex',
    'pendingPrimaryCheckoutChangeIndex',
    'pendingSpendingLimitChangeIndex',
    'pendingSwapAccessChangeIndex',
    'pendingOtherAssetsChangeIndex',
  ])('leaves the change %s still names', async (column) => {
    const { service } = setUp({
      proposals: [finished(1n), finished(2n)],
      account: { [column]: '1' },
    });

    await expect(service.reclaim(NOW)).resolves.toBe(1);
  });

  it('leaves the change a recovery signer still names', async () => {
    const { service } = setUp({
      recovery: [{ settingsAddress: settings.toBase58(), changeIndex: '1' }],
    });

    await expect(service.reclaim(NOW)).resolves.toBe(0);
  });

  it('skips a proposal with no settings transaction to close', async () => {
    const { service } = setUp({ transactionMissing: true });

    await expect(service.reclaim(NOW)).resolves.toBe(0);
  });

  it('leaves the records of an Account still setting up', async () => {
    const { service, submit } = setUp({ provisioned: false });

    await expect(service.reclaim(NOW)).resolves.toBe(0);
    expect(submit).not.toHaveBeenCalled();
  });

  it('leaves the records of an Account it cannot read', async () => {
    const { service } = setUp({
      readSettings: () => Promise.reject(new Error('rpc down')),
    });

    await expect(service.reclaim(NOW)).resolves.toBe(0);
  });

  it('closes the rest of a batch when one close is refused', async () => {
    const submit = jest
      .fn()
      .mockRejectedValueOnce(new Error('batch refused'))
      .mockRejectedValueOnce(new Error('this one'))
      .mockResolvedValue('signature');
    const { service } = setUp({
      proposals: [finished(1n), finished(2n), finished(3n)],
      submit,
    });

    await expect(service.reclaim(NOW)).resolves.toBe(2);
  });

  it('sends at most four transactions of five in a run', async () => {
    const { service, submit } = setUp({
      proposals: Array.from({ length: 30 }, (_, i) => finished(BigInt(i + 1))),
    });

    await expect(service.reclaim(NOW)).resolves.toBe(20);
    expect(submit).toHaveBeenCalledTimes(4);
  });
});
