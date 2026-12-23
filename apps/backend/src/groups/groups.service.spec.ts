import type { ConfigService } from '@nestjs/config';
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
  type TransactionInstruction,
} from '@solana/web3.js';
import {
  buildConfirmLeave,
  buildFinishLeave,
  buildLeaveGroup,
  checkGroupMessage,
  deriveAccountAddresses,
  deriveGroupPolicies,
  groupPaymentMessage,
  groupPaymentTransfers,
  TOKEN_PROGRAM_ID,
  type ProposalState,
  type SettingsState,
  type SpendingLimit,
} from '@prydd/smart-account';
import { SeedTakenError } from '../account/account.errors';
import type {
  SpendChain,
  SquadsAccountStore,
} from '../account/account.interface';
import type { NamesService } from '../names/names.service';
import type { NamesStore } from '../names/names.store';
import { InMemoryPreparedTxStore } from '../prepared/prepared-tx.memory';
import { PresenceProofRequiredError } from '../transfer/transfer.errors';
import {
  SendRefusedError,
  type SendLimitsService,
} from '../transfer/send-limits';
import type { TransferService } from '../transfer/transfer.service';
import type {
  Group,
  GroupLeave,
  GroupMember,
  GroupPayment,
  GroupRecords,
} from './group-records';
import type { GroupsChain } from './groups-chain';
import { GroupError } from './groups.errors';
import { GroupsService } from './groups.service';
import { MOVEMENT_LIMIT } from './groups';

const GROUP = '6f1e1c1e-7a52-4a8e-9a39-2b8a4a1f0c11';
const PAYMENT = '0b6a7f52-31c4-4b1a-8f0e-3f1d2c4b5a69';
const USDC = Keypair.generate().publicKey;
const FEE_PAYER = Keypair.generate().publicKey.toBase58();
const SEED = 7n;
const addresses = deriveAccountAddresses(SEED);
const policies = deriveGroupPolicies(addresses.settings, 3);
const key = () => Keypair.generate().publicKey.toBase58();

/** The fee payer opening a recipient's USDC account, as a Send does. */
function openFor(recipient: string) {
  return createAssociatedTokenAccountIdempotentInstruction(
    new PublicKey(FEE_PAYER),
    getAssociatedTokenAddressSync(
      USDC,
      new PublicKey(recipient),
      true,
      TOKEN_PROGRAM_ID,
    ),
    new PublicKey(recipient),
    USDC,
    TOKEN_PROGRAM_ID,
  );
}

function limit(remaining: bigint, max = 50_000_000n): SpendingLimit {
  return {
    policy: policies.limits[1],
    mint: USDC,
    maxPerUse: max,
    maxPerPeriod: max,
    remainingInPeriod: remaining,
    period: 'Daily',
    destinations: [],
  };
}

function proposal(
  status: ProposalState['status'],
  votes: Partial<ProposalState> = {},
): ProposalState {
  return {
    approved: [],
    rejected: [],
    cancelled: [],
    settled: !['Active', 'Approved'].includes(status),
    status,
    statusTimestamp: null,
    ...votes,
  };
}

const LEAVE = '9d1c2b3a-4e5f-4a6b-8c7d-1e2f3a4b5c6d';
const DAY = 86_400;

function setup({
  status = 'active' as Group['status'],
  balance = 1_000_000_000n,
  payments = [] as Partial<GroupPayment>[],
  realCompile = false,
  leave = null as Partial<GroupLeave> | null,
} = {}) {
  const group: Group = {
    id: GROUP,
    name: 'Lagos trip',
    kind: 'trip',
    art: 'travel',
    settingsSeed: SEED,
    settingsAddress: addresses.settings.toBase58(),
    vaultAddress: addresses.vault.toBase58(),
    createdBy: 'ada',
    seats: 3,
    dailyLimitRaw: 50_000_000n,
    status,
    createdAt: new Date(0),
    activatedAt: null,
    closedAt: null,
  };
  const members: GroupMember[] = ['ada', 'bayo', 'chi'].map(
    (userId, position) => ({
      groupId: GROUP,
      userId,
      signer: key(),
      position,
      joinedAt: new Date(0),
      leftAt: null,
    }),
  );
  const leaves: GroupLeave[] = leave
    ? [
        {
          id: LEAVE,
          groupId: GROUP,
          userId: 'chi',
          transactionIndex: 10n,
          status: 'waiting',
          confirmedBy: null,
          requestedAt: new Date(0),
          confirmedAt: null,
          decidedAt: null,
          ...leave,
        },
      ]
    : [];
  const rows: GroupPayment[] = payments.map((p) => ({
    id: PAYMENT,
    groupId: GROUP,
    proposedBy: 'ada',
    route: 'shared',
    transactionIndex: 3n,
    amountRaw: 400_000_000n,
    destination: key(),
    destinationTokenAccount: key(),
    recipientLabel: 'tolu',
    note: null,
    status: 'waiting',
    decidedBy: null,
    signature: 'proposed',
    createdAt: new Date(0),
    decidedAt: null,
    ...p,
  }));
  const records = {
    oneAtATime: jest.fn((_: string, fn: () => Promise<unknown>) => fn()),
    joinedCounts: jest.fn().mockResolvedValue(new Map()),
    startedCount: jest.fn().mockResolvedValue(0),
    create: jest.fn().mockResolvedValue(group),
    forUser: jest.fn().mockResolvedValue([group]),
    closedBefore: jest.fn().mockResolvedValue([]),
    reopen: jest.fn().mockResolvedValue(undefined),
    vaultsToEmpty: jest.fn().mockResolvedValue([group.vaultAddress]),
    find: jest.fn((id: string) => Promise.resolve(id === GROUP ? group : null)),
    members: jest.fn().mockResolvedValue(members),
    activate: jest.fn().mockResolvedValue(undefined),
    waitingCounts: jest.fn().mockResolvedValue(new Map()),
    waiting: jest
      .fn()
      .mockResolvedValue(rows.filter((r) => r.status === 'waiting')),
    recent: jest.fn().mockResolvedValue(rows),
    findPayment: jest.fn((_: string, id: string) =>
      Promise.resolve(rows.find((r) => r.id === id) ?? null),
    ),
    insertPayment: jest.fn((p: Omit<GroupPayment, 'id'>) =>
      Promise.resolve({ ...p, id: 'new-payment' }),
    ),
    decide: jest.fn().mockResolvedValue(true),
    memberCounts: jest.fn((ids: string[]) =>
      Promise.resolve(new Map(ids.map((id) => [id, members.length]))),
    ),
    openLeaves: jest.fn().mockResolvedValue(leaves),
    insertLeave: jest.fn((l: Partial<GroupLeave>) =>
      Promise.resolve({ ...l, id: 'new-leave', status: 'waiting' }),
    ),
    confirmLeave: jest.fn().mockResolvedValue(undefined),
    finishLeave: jest.fn().mockResolvedValue(undefined),
    startedSince: jest.fn().mockResolvedValue(0),
    leavesAskedSince: jest.fn().mockResolvedValue({ group: 0, user: 0 }),
    reserveLeave: jest.fn().mockResolvedValue(true),
    voidLeave: jest.fn().mockResolvedValue(undefined),
    close: jest.fn().mockResolvedValue([]),
    movements: jest
      .fn()
      .mockResolvedValue({ movements: [], completeAfter: null }),
  };
  const readSettings = jest.fn(
    (): Promise<SettingsState> =>
      Promise.resolve({
        timeLockSeconds: DAY,
        transactionIndex: 9n,
        staleTransactionIndex: 0n,
        signers: members.map((m) => ({
          key: new PublicKey(m.signer),
          permissions: { mask: 7 },
        })),
        policySeed: 4n,
      }),
  );
  const readSettingsProposal = jest.fn(
    (): Promise<ProposalState | null> =>
      Promise.resolve(
        leave ? proposal('Active', { approved: [members[2].signer] }) : null,
      ),
  );
  const chain = {
    createGroup: jest.fn().mockResolvedValue({
      settingsSeed: SEED,
      settingsAddress: addresses.settings.toBase58(),
      vaultAddress: addresses.vault.toBase58(),
      signature: 'created',
    }),
    readSetup: jest.fn(),
    checkAccounts: jest.fn().mockResolvedValue(null),
    closedPayment: jest.fn().mockResolvedValue(null),
    tokenBalances: jest.fn((owners: string[]) =>
      Promise.resolve(new Map(owners.map((o) => [o, balance]))),
    ),
    readLimit: jest.fn().mockResolvedValue(limit(50_000_000n)),
    readTransactionIndex: jest.fn().mockResolvedValue(4n),
    readStaleIndex: jest.fn().mockResolvedValue(0n),
    readSettings,
    readSettingsProposal,
    readSettingsChange: jest.fn(async () => ({
      settings: await readSettings(),
      proposal: await readSettingsProposal(),
    })),
    readProposals: jest.fn().mockResolvedValue(new Map()),
    sign: jest.fn((wire: string) =>
      Promise.resolve({ wire, signature: 'landed' }),
    ),
    broadcast: jest.fn().mockResolvedValue(undefined),
    waitFor: jest.fn().mockResolvedValue(undefined),
    closePayment: jest.fn().mockResolvedValue(undefined),
  };
  const compiled: { instructions: TransactionInstruction[] }[] = [];
  const spend = {
    feePayer: FEE_PAYER,
    tokenProgramFor: jest.fn().mockResolvedValue(TOKEN_PROGRAM_ID),
    createDestinationTokenAccount: jest.fn().mockResolvedValue(null),
    wouldSucceed: jest.fn().mockResolvedValue(false),
    compile: jest.fn((params: { instructions: TransactionInstruction[] }) => {
      compiled.push(params);
      const message = new TransactionMessage({
        payerKey: new PublicKey(FEE_PAYER),
        recentBlockhash: key(),
        instructions: realCompile
          ? [
              ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1000 }),
              ...params.instructions,
            ]
          : [
              SystemProgram.transfer({
                fromPubkey: new PublicKey(FEE_PAYER),
                toPubkey: new PublicKey(key()),
                lamports: 1,
              }),
            ],
      }).compileToV0Message();
      return Promise.resolve({
        unsignedTxBase64: Buffer.from(
          new VersionedTransaction(message).serialize(),
        ).toString('base64'),
        messageBase64: Buffer.from(message.serialize()).toString('base64'),
        blockhash: message.recentBlockhash,
        lastValidBlockHeight: 100,
      });
    }),
  };
  const primary: Record<string, string> = {
    ada: key(),
    bayo: key(),
    chi: key(),
  };
  const accounts = {
    findByUserId: jest.fn((userId: string) =>
      Promise.resolve(
        primary[userId] ? { userId, primarySigner: primary[userId] } : null,
      ),
    ),
  };
  const held: Record<string, string> = { bayo: 'bayo', chi: 'chi', ada: 'ada' };
  const nameRecords = {
    liveForName: jest.fn((name: string) =>
      Promise.resolve(
        held[name] ? { userId: held[name], status: 'active', name } : null,
      ),
    ),
    activeNamesFor: jest.fn().mockResolvedValue(new Map([['bayo', 'bayo']])),
  };
  const recipient = key();
  const names = {
    lookup: jest.fn((name: string) =>
      Promise.resolve(name === 'tolu' ? { name, address: recipient } : null),
    ),
  };
  const transfers = { requirePaymentPresence: jest.fn() };
  const sendLimits = {
    assertAllowed: jest.fn().mockResolvedValue(undefined),
    reserve: jest.fn().mockResolvedValue(undefined),
  };
  const prepared = new InMemoryPreparedTxStore();
  const service = new GroupsService(
    records as unknown as GroupRecords,
    chain as unknown as GroupsChain,
    spend as unknown as SpendChain,
    accounts as unknown as SquadsAccountStore,
    nameRecords as unknown as NamesStore,
    names as unknown as NamesService,
    prepared,
    transfers as unknown as TransferService,
    { getOrThrow: () => USDC.toBase58() } as unknown as ConfigService,
    sendLimits as unknown as SendLimitsService,
  );
  return {
    service,
    records,
    prepared,
    chain,
    spend,
    transfers,
    sendLimits,
    members,
    compiled,
    recipient,
    primary,
  };
}

const pay = (amountRaw: string) => ({ recipientName: 'tolu', amountRaw });

describe('GroupsService', () => {
  describe('routing a payment', () => {
    it('pays alone when the limit has room', async () => {
      const { service, spend } = setup();
      const prepared = await service.preparePayment(
        'bayo',
        GROUP,
        pay('30000000'),
      );
      expect(prepared).toMatchObject({
        route: 'alone',
        recipientLabel: 'tolu',
        transactionIndex: null,
      });
      expect(spend.wouldSucceed).not.toHaveBeenCalled();
    });

    it('asks the program when the stored counter reads spent, and pays alone if the day rolled over', async () => {
      const { service, chain, spend } = setup();
      chain.readLimit.mockResolvedValue(limit(0n));
      spend.wouldSucceed.mockResolvedValue(true);
      await expect(
        service.preparePayment('bayo', GROUP, pay('30000000')),
      ).resolves.toMatchObject({ route: 'alone' });
      expect(spend.wouldSucceed).toHaveBeenCalledTimes(1);
    });

    it('waits for a second member when the limit is spent, at the next proposal index', async () => {
      const { service, chain } = setup();
      chain.readLimit.mockResolvedValue(limit(10_000_000n));
      await expect(
        service.preparePayment('bayo', GROUP, pay('30000000')),
      ).resolves.toMatchObject({ route: 'shared', transactionIndex: '5' });
      expect(chain.readTransactionIndex).toHaveBeenCalledWith(
        policies.shared.toBase58(),
      );
    });

    it('never asks the program about an amount above the limit itself', async () => {
      const { service, spend } = setup();
      await expect(
        service.preparePayment('bayo', GROUP, pay('400000000')),
      ).resolves.toMatchObject({ route: 'shared' });
      expect(spend.wouldSucceed).not.toHaveBeenCalled();
    });

    it('refuses more than the group holds', async () => {
      const { service } = setup({ balance: 5_000_000n });
      await expect(
        service.preparePayment('bayo', GROUP, pay('30000000')),
      ).rejects.toMatchObject({ code: 'GROUP_BALANCE_SHORT' });
    });

    it('refuses a recipient name nobody holds', async () => {
      const { service } = setup();
      await expect(
        service.preparePayment('bayo', GROUP, {
          recipientName: 'nobody',
          amountRaw: '1',
        }),
      ).rejects.toMatchObject({
        code: 'GROUP_RECIPIENT_UNKNOWN',
        detail: { name: 'nobody' },
      });
    });

    it('labels a raw address by its ends', async () => {
      const { service } = setup();
      const address = key();
      await expect(
        service.preparePayment('bayo', GROUP, {
          recipientAddress: address,
          amountRaw: '1000000',
        }),
      ).resolves.toMatchObject({
        destination: address,
        recipientLabel: `${address.slice(0, 4)}…${address.slice(-4)}`,
      });
    });

    it('refuses payments before setup is done', async () => {
      const { service } = setup({ status: 'setting-up' });
      await expect(
        service.preparePayment('bayo', GROUP, pay('1')),
      ).rejects.toMatchObject({ code: 'GROUP_NOT_ACTIVE' });
    });
  });

  describe('creating a group', () => {
    const input = {
      name: 'Lagos trip',
      kind: 'trip' as const,
      art: 'travel' as const,
      dailyLimitRaw: '50000000',
    };

    it('puts the creator first and the others in the order named', async () => {
      const { service, records, chain, primary } = setup();
      await expect(
        service.create('ada', { ...input, memberNames: ['Chi', 'bayo'] }),
      ).resolves.toEqual({ id: GROUP });
      expect(chain.createGroup).toHaveBeenCalledWith(primary.ada);
      expect(records.create).toHaveBeenCalledWith(expect.anything(), [
        { userId: 'ada', signer: primary.ada, position: 0 },
        { userId: 'chi', signer: primary.chi, position: 1 },
        { userId: 'bayo', signer: primary.bayo, position: 2 },
      ]);
    });

    it('names the member it could not find', async () => {
      const { service, chain } = setup();
      await expect(
        service.create('ada', { ...input, memberNames: ['bayo', 'zed'] }),
      ).rejects.toMatchObject({
        code: 'GROUP_MEMBER_UNKNOWN',
        detail: { name: 'zed' },
      });
      expect(chain.createGroup).not.toHaveBeenCalled();
    });

    it('refuses a name twice, or the creator among the others', async () => {
      const { service } = setup();
      await expect(
        service.create('ada', { ...input, memberNames: ['bayo', 'Bayo'] }),
      ).rejects.toMatchObject({ code: 'GROUP_MEMBER_REPEATED' });
      await expect(
        service.create('ada', { ...input, memberNames: ['ada'] }),
      ).rejects.toMatchObject({ code: 'GROUP_MEMBER_REPEATED' });
    });

    it('refuses a member already in thirty groups, and an eleventh of your own', async () => {
      const { service, records, chain } = setup();
      records.joinedCounts.mockResolvedValue(new Map([['bayo', 30]]));
      await expect(
        service.create('ada', { ...input, memberNames: ['bayo'] }),
      ).rejects.toMatchObject({
        code: 'GROUP_LIMIT',
        detail: { name: 'bayo' },
      });
      records.joinedCounts.mockResolvedValue(new Map([['ada', 30]]));
      records.startedCount.mockResolvedValue(10);
      await expect(
        service.create('ada', { ...input, memberNames: ['bayo'] }),
      ).rejects.toMatchObject({ code: 'GROUP_LIMIT', detail: {} });
      expect(chain.createGroup).not.toHaveBeenCalled();
    });

    it('refuses someone who started ten groups this month, closed or not', async () => {
      const { service, records, chain } = setup();
      records.startedSince.mockResolvedValue(10);
      await expect(
        service.create('ada', { ...input, memberNames: ['bayo'] }),
      ).rejects.toMatchObject({ code: 'GROUP_LIMIT' });
      expect(chain.createGroup).not.toHaveBeenCalled();
      await expect(service.list('ada')).resolves.toMatchObject({
        canCreate: false,
      });
      records.forUser.mockResolvedValue([]);
      await expect(service.list('ada')).resolves.toMatchObject({
        groups: [],
        canCreate: false,
      });
    });

    it('retries a lost settings seed race', async () => {
      const { service, chain } = setup();
      chain.createGroup.mockRejectedValueOnce(new SeedTakenError('taken'));
      await service.create('ada', { ...input, memberNames: ['bayo'] });
      expect(chain.createGroup).toHaveBeenCalledTimes(2);
    });
  });

  describe('submitting', () => {
    it('refuses a transaction it did not prepare, without signing it', async () => {
      const { service, spend, chain } = setup();
      const { unsignedTxBase64 } = await spend.compile({ instructions: [] });
      await expect(
        service.submit('bayo', GROUP, unsignedTxBase64),
      ).rejects.toMatchObject({ code: 'GROUP_NOT_PREPARED' });
      await expect(
        service.submit('bayo', GROUP, 'not a transaction'),
      ).rejects.toMatchObject({ code: 'GROUP_NOT_PREPARED' });
      expect(chain.sign).not.toHaveBeenCalled();
    });

    it('refuses a transaction prepared for someone else or another group', async () => {
      const { service, chain } = setup();
      const { transactionBase64 } = await service.preparePayment(
        'bayo',
        GROUP,
        pay('1000000'),
      );
      await expect(
        service.submit('chi', GROUP, transactionBase64, 'proof'),
      ).rejects.toMatchObject({ code: 'GROUP_NOT_PREPARED' });
      await expect(
        service.submit('bayo', PAYMENT, transactionBase64, 'proof'),
      ).rejects.toMatchObject({ code: 'GROUP_NOT_PREPARED' });
      expect(chain.sign).not.toHaveBeenCalled();
    });

    it('refuses a payment with no presence proof, before anything is signed', async () => {
      const { service, chain, transfers, records } = setup();
      transfers.requirePaymentPresence.mockRejectedValue(
        new PresenceProofRequiredError('this send needs the device key'),
      );
      const { transactionBase64 } = await service.preparePayment(
        'bayo',
        GROUP,
        pay('1000000'),
      );
      await expect(
        service.submit('bayo', GROUP, transactionBase64),
      ).rejects.toBeInstanceOf(PresenceProofRequiredError);
      expect(transfers.requirePaymentPresence).toHaveBeenCalledWith(
        'bayo',
        GROUP,
        transactionBase64,
        undefined,
      );
      expect(chain.sign).not.toHaveBeenCalled();
      expect(records.insertPayment).not.toHaveBeenCalled();
    });

    it('sends a payment with a presence proof and records it as sent', async () => {
      const { service, chain, transfers, records, recipient } = setup();
      const { transactionBase64 } = await service.preparePayment(
        'bayo',
        GROUP,
        { ...pay('1000000'), note: ' dinner ' },
      );
      await expect(
        service.submit('bayo', GROUP, transactionBase64, 'proof'),
      ).resolves.toEqual({
        signature: 'landed',
        status: 'sent',
        paymentId: 'new-payment',
      });
      expect(transfers.requirePaymentPresence).toHaveBeenCalledWith(
        'bayo',
        GROUP,
        transactionBase64,
        'proof',
      );
      expect(chain.sign).toHaveBeenCalledWith(transactionBase64);
      expect(chain.broadcast).toHaveBeenCalledWith(transactionBase64, 'landed');
      expect(chain.waitFor).toHaveBeenCalledWith(
        'landed',
        transactionBase64,
        100,
      );
      expect(records.insertPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          route: 'alone',
          status: 'sent',
          destination: recipient,
          amountRaw: 1_000_000n,
          note: 'dinner',
          signature: 'landed',
          proposedBy: 'bayo',
        }),
      );
      // The reply was lost and the phone sent the same transaction again.
      await expect(
        service.submit('bayo', GROUP, transactionBase64, 'proof'),
      ).resolves.toEqual({
        signature: 'landed',
        status: 'sent',
        paymentId: 'new-payment',
      });
      expect(chain.sign).toHaveBeenCalledTimes(1);
      expect(records.insertPayment).toHaveBeenCalledTimes(1);
      expect(transfers.requirePaymentPresence).toHaveBeenCalledTimes(1);
    });

    it('saves a landed proposal on a retry when saving it failed, without sending it again', async () => {
      const { service, chain, transfers, records, sendLimits } = setup();
      chain.readLimit.mockResolvedValue(limit(0n));
      const { transactionBase64 } = await service.preparePayment(
        'bayo',
        GROUP,
        pay('30000000'),
      );
      records.insertPayment.mockRejectedValueOnce(new Error('db down'));
      await expect(
        service.submit('bayo', GROUP, transactionBase64, 'proof'),
      ).rejects.toThrow('db down');

      await expect(
        service.submit('bayo', GROUP, transactionBase64, 'proof'),
      ).resolves.toMatchObject({ signature: 'landed', status: 'waiting' });
      expect(chain.sign).toHaveBeenCalledTimes(1);
      expect(transfers.requirePaymentPresence).toHaveBeenCalledTimes(1);
      expect(sendLimits.reserve).toHaveBeenCalledTimes(1);
      expect(records.insertPayment).toHaveBeenLastCalledWith(
        expect.objectContaining({ signature: 'landed', transactionIndex: 5n }),
      );
      await expect(
        service.submit('bayo', GROUP, transactionBase64, 'proof'),
      ).resolves.toMatchObject({ signature: 'landed', status: 'waiting' });
      expect(records.insertPayment).toHaveBeenCalledTimes(2);
    });

    it('asks after a sent payment it could not confirm, and saves it once it lands', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      try {
        const { service, chain, transfers, records, sendLimits } = setup();
        const { transactionBase64 } = await service.preparePayment(
          'bayo',
          GROUP,
          pay('1000000'),
        );
        chain.waitFor.mockRejectedValueOnce(
          new GroupError('GROUP_STILL_CONFIRMING', 'Still being confirmed.'),
        );
        await expect(
          service.submit('bayo', GROUP, transactionBase64, 'proof'),
        ).rejects.toMatchObject({ code: 'GROUP_STILL_CONFIRMING' });
        expect(records.insertPayment).not.toHaveBeenCalled();

        // Nobody sends it again: the server finds out for itself.
        await jest.advanceTimersByTimeAsync(20_000);
        expect(records.insertPayment).toHaveBeenCalledTimes(1);

        await expect(
          service.submit('bayo', GROUP, transactionBase64, 'proof'),
        ).resolves.toMatchObject({ signature: 'landed', status: 'sent' });
        expect(chain.sign).toHaveBeenCalledTimes(1);
        expect(chain.waitFor).toHaveBeenCalledTimes(2);
        expect(transfers.requirePaymentPresence).toHaveBeenCalledTimes(1);
        expect(sendLimits.reserve).toHaveBeenCalledTimes(1);
        expect(records.insertPayment).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('keeps a payment no endpoint answered for, and asks after it rather than sending it again', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      try {
        const { service, chain, records } = setup();
        const { transactionBase64 } = await service.preparePayment(
          'bayo',
          GROUP,
          pay('1000000'),
        );
        chain.broadcast.mockRejectedValueOnce(
          new GroupError('GROUP_STILL_CONFIRMING', 'Still being confirmed.'),
        );
        await expect(
          service.submit('bayo', GROUP, transactionBase64, 'proof'),
        ).rejects.toMatchObject({ code: 'GROUP_STILL_CONFIRMING' });
        expect(records.insertPayment).not.toHaveBeenCalled();

        // It landed after all: the server finds out and saves it.
        await jest.advanceTimersByTimeAsync(20_000);
        expect(records.insertPayment).toHaveBeenCalledTimes(1);
        await expect(
          service.submit('bayo', GROUP, transactionBase64, 'proof'),
        ).resolves.toMatchObject({ signature: 'landed', status: 'sent' });
        expect(chain.sign).toHaveBeenCalledTimes(1);
        expect(chain.broadcast).toHaveBeenCalledTimes(1);
        expect(chain.waitFor).toHaveBeenCalledWith(
          'landed',
          transactionBase64,
          100,
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('lets a payment the network refused be sent again', async () => {
      const { service, chain, records } = setup();
      const { transactionBase64 } = await service.preparePayment(
        'bayo',
        GROUP,
        pay('1000000'),
      );
      chain.broadcast.mockRejectedValueOnce(
        new GroupError('GROUP_CHAIN_FAILED', 'Refused.'),
      );
      await expect(
        service.submit('bayo', GROUP, transactionBase64, 'proof'),
      ).rejects.toMatchObject({ code: 'GROUP_CHAIN_FAILED' });
      expect(chain.waitFor).not.toHaveBeenCalled();

      await expect(
        service.submit('bayo', GROUP, transactionBase64, 'proof'),
      ).resolves.toMatchObject({ signature: 'landed', status: 'sent' });
      expect(chain.broadcast).toHaveBeenCalledTimes(2);
      expect(records.insertPayment).toHaveBeenCalledTimes(1);
    });

    it('counts a payment that opens the recipient account against the Send allowance', async () => {
      const { service, spend, sendLimits, recipient } = setup();
      spend.createDestinationTokenAccount.mockResolvedValue(
        SystemProgram.transfer({
          fromPubkey: new PublicKey(FEE_PAYER),
          toPubkey: new PublicKey(FEE_PAYER),
          lamports: 1,
        }),
      );
      const { transactionBase64 } = await service.preparePayment(
        'bayo',
        GROUP,
        pay('1000000'),
      );
      expect(sendLimits.assertAllowed).toHaveBeenCalledWith('bayo', {
        destination: recipient,
        opensAccount: true,
      });
      await service.submit('bayo', GROUP, transactionBase64, 'proof');
      const [[userId, reserved]] = sendLimits.reserve.mock.calls as [
        [
          string,
          { intentId: string; destination: string; opensAccount: boolean },
        ],
      ];
      expect(userId).toBe('bayo');
      expect(reserved.intentId).toMatch(/^group:/);
      expect(reserved).toMatchObject({
        destination: recipient,
        opensAccount: true,
      });
    });

    it('refuses a payment past the new recipient allowance before anything is signed', async () => {
      const { service, spend, sendLimits } = setup();
      sendLimits.assertAllowed.mockRejectedValue(
        new SendRefusedError('NEW_RECIPIENT_LIMIT', 'Too many new recipients'),
      );
      await expect(
        service.preparePayment('bayo', GROUP, pay('1000000')),
      ).rejects.toMatchObject({ code: 'NEW_RECIPIENT_LIMIT' });
      expect(spend.compile).not.toHaveBeenCalled();
    });

    it('records a proposal as waiting at its index', async () => {
      const { service, chain, records } = setup();
      chain.readLimit.mockResolvedValue(limit(0n));
      const { transactionBase64 } = await service.preparePayment(
        'bayo',
        GROUP,
        pay('30000000'),
      );
      await expect(
        service.submit('bayo', GROUP, transactionBase64, 'proof'),
      ).resolves.toMatchObject({ status: 'waiting' });
      expect(records.insertPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          route: 'shared',
          status: 'waiting',
          transactionIndex: 5n,
        }),
      );
    });

    it('declines without a presence proof and records who declined', async () => {
      const { service, chain, transfers, records, members } = setup({
        payments: [{}],
      });
      chain.readProposals.mockResolvedValue(
        new Map([[3n, proposal('Active', { rejected: [members[1].signer] })]]),
      );
      const { transactionBase64 } = await service.prepareDecline(
        'chi',
        GROUP,
        PAYMENT,
      );
      await expect(
        service.submit('chi', GROUP, transactionBase64),
      ).resolves.toMatchObject({ status: 'declined', paymentId: PAYMENT });
      expect(transfers.requirePaymentPresence).not.toHaveBeenCalled();
      expect(records.decide).toHaveBeenCalledWith(
        PAYMENT,
        expect.objectContaining({ status: 'declined', decidedBy: 'chi' }),
      );
    });

    it('needs a presence proof to approve, referenced by the payment', async () => {
      const { service, transfers, records } = setup({ payments: [{}] });
      const { transactionBase64 } = await service.prepareApprove(
        'chi',
        GROUP,
        PAYMENT,
      );
      await service.submit('chi', GROUP, transactionBase64, 'proof');
      expect(transfers.requirePaymentPresence).toHaveBeenCalledWith(
        'chi',
        PAYMENT,
        transactionBase64,
        'proof',
      );
      expect(records.decide).toHaveBeenCalledWith(
        PAYMENT,
        expect.objectContaining({
          status: 'sent',
          decidedBy: 'chi',
          signature: 'landed',
        }),
      );
    });
  });

  describe('approving after the recipient closed their account', () => {
    it('opens it again, counted against the approver', async () => {
      const recipient = key();
      const { service, spend, sendLimits } = setup({
        payments: [{ destination: recipient }],
      });
      spend.createDestinationTokenAccount.mockResolvedValue(openFor(recipient));
      const { transactionBase64 } = await service.prepareApprove(
        'chi',
        GROUP,
        PAYMENT,
      );
      expect(sendLimits.assertAllowed).toHaveBeenCalledWith('chi', {
        destination: recipient,
        opensAccount: true,
      });
      await service.submit('chi', GROUP, transactionBase64, 'proof');
      const [[userId, reserved]] = sendLimits.reserve.mock.calls as [
        [string, { destination: string; opensAccount: boolean }],
      ];
      expect(userId).toBe('chi');
      expect(reserved).toMatchObject({
        destination: recipient,
        opensAccount: true,
      });
    });

    it('refuses before anything is signed once the approver has no allowance left', async () => {
      const recipient = key();
      const { service, spend, sendLimits } = setup({
        payments: [{ destination: recipient }],
      });
      spend.createDestinationTokenAccount.mockResolvedValue(openFor(recipient));
      sendLimits.assertAllowed.mockRejectedValue(
        new SendRefusedError('NEW_RECIPIENT_LIMIT', 'Limit reached.'),
      );
      await expect(
        service.prepareApprove('chi', GROUP, PAYMENT),
      ).rejects.toBeInstanceOf(SendRefusedError);
      expect(spend.compile).not.toHaveBeenCalled();
    });

    it('still holds the approver to their send restrictions when the account is there', async () => {
      const recipient = key();
      const { service, sendLimits } = setup({
        payments: [{ destination: recipient }],
      });
      const { transactionBase64 } = await service.prepareApprove(
        'chi',
        GROUP,
        PAYMENT,
      );
      expect(sendLimits.assertAllowed).toHaveBeenCalledWith('chi', {
        destination: recipient,
        opensAccount: false,
      });
      await service.submit('chi', GROUP, transactionBase64, 'proof');
      expect(sendLimits.reserve).toHaveBeenCalledWith(
        'chi',
        expect.objectContaining({
          destination: recipient,
          opensAccount: false,
        }),
      );
    });

    it('refuses an approver whose sending is blocked', async () => {
      const { service, sendLimits, spend } = setup({ payments: [{}] });
      sendLimits.assertAllowed.mockRejectedValue(
        new SendRefusedError('SENDS_BLOCKED', 'Sending is paused.'),
      );
      await expect(
        service.prepareApprove('chi', GROUP, PAYMENT),
      ).rejects.toBeInstanceOf(SendRefusedError);
      expect(spend.compile).not.toHaveBeenCalled();
    });
  });

  describe('deciding on a waiting payment', () => {
    it('does not let the proposer approve or decline their own payment', async () => {
      const { service, spend } = setup({ payments: [{}] });
      await expect(
        service.prepareApprove('ada', GROUP, PAYMENT),
      ).rejects.toMatchObject({ code: 'GROUP_OWN_PAYMENT' });
      await expect(
        service.prepareDecline('ada', GROUP, PAYMENT),
      ).rejects.toMatchObject({ code: 'GROUP_OWN_PAYMENT' });
      expect(spend.compile).not.toHaveBeenCalled();
    });

    it('refuses one the chain already settled', async () => {
      const { service, chain, records } = setup({ payments: [{}] });
      chain.readProposals.mockResolvedValue(
        new Map([[3n, proposal('Executed')]]),
      );
      await expect(
        service.prepareApprove('chi', GROUP, PAYMENT),
      ).rejects.toMatchObject({ code: 'GROUP_PAYMENT_NOT_WAITING' });
      expect(records.decide).toHaveBeenCalledWith(
        PAYMENT,
        expect.objectContaining({ status: 'sent' }),
      );
    });

    it('refuses one already decided here', async () => {
      const { service } = setup({ payments: [{ status: 'declined' }] });
      await expect(
        service.prepareApprove('chi', GROUP, PAYMENT),
      ).rejects.toMatchObject({ code: 'GROUP_PAYMENT_NOT_WAITING' });
    });

    it('refuses a non-member as if the group did not exist', async () => {
      const { service } = setup({ payments: [{}] });
      await expect(
        service.prepareApprove('eve', GROUP, PAYMENT),
      ).rejects.toMatchObject({ code: 'GROUP_NOT_FOUND' });
    });

    it('treats a first decline among three as a vote, so the payment keeps waiting', async () => {
      const { service, chain, records, compiled, members } = setup({
        payments: [{}],
      });
      chain.readProposals.mockResolvedValue(
        new Map([[3n, proposal('Active')]]),
      );
      const { transactionBase64 } = await service.prepareDecline(
        'chi',
        GROUP,
        PAYMENT,
      );
      expect(compiled.at(-1)!.instructions).toHaveLength(1);
      chain.readProposals.mockResolvedValue(
        new Map([[3n, proposal('Active', { rejected: [members[2].signer] })]]),
      );
      await expect(
        service.submit('chi', GROUP, transactionBase64),
      ).resolves.toMatchObject({ status: 'waiting', paymentId: PAYMENT });
      expect(records.decide).not.toHaveBeenCalled();
    });

    it('closes the payment with the decline that settles it, rent back to the fee payer', async () => {
      const { service, chain, records, compiled, members } = setup({
        payments: [{}],
      });
      chain.readProposals.mockResolvedValue(
        new Map([[3n, proposal('Active', { rejected: [members[1].signer] })]]),
      );
      const { transactionBase64 } = await service.prepareDecline(
        'chi',
        GROUP,
        PAYMENT,
      );
      const [, close] = compiled.at(-1)!.instructions;
      expect(close.keys.map((k) => k.pubkey.toBase58())).toContain(FEE_PAYER);
      chain.readProposals.mockResolvedValue(new Map());
      await expect(
        service.submit('chi', GROUP, transactionBase64),
      ).resolves.toMatchObject({ status: 'declined' });
      expect(records.decide).toHaveBeenCalledWith(
        PAYMENT,
        expect.objectContaining({ status: 'declined', decidedBy: 'chi' }),
      );
    });

    it('leaves a payment waiting when a vote finds it already closed by someone else', async () => {
      const { service, chain, records } = setup({ payments: [{}] });
      chain.readProposals.mockResolvedValue(
        new Map([[3n, proposal('Active')]]),
      );
      const { transactionBase64 } = await service.prepareDecline(
        'chi',
        GROUP,
        PAYMENT,
      );
      // Bayo approved, executed and closed it before this decline was saved.
      chain.readProposals.mockResolvedValue(new Map());
      await expect(
        service.submit('chi', GROUP, transactionBase64),
      ).resolves.toMatchObject({ status: 'waiting' });
      expect(records.decide).not.toHaveBeenCalled();
    });

    it('records a decline that did not close the payment once the chain reads it rejected', async () => {
      const { service, chain, records, members } = setup({ payments: [{}] });
      chain.readProposals.mockResolvedValue(
        new Map([[3n, proposal('Active')]]),
      );
      const { transactionBase64 } = await service.prepareDecline(
        'chi',
        GROUP,
        PAYMENT,
      );
      chain.readProposals.mockResolvedValue(
        new Map([
          [
            3n,
            proposal('Rejected', {
              rejected: [members[1].signer, members[2].signer],
            }),
          ],
        ]),
      );
      await expect(
        service.submit('chi', GROUP, transactionBase64),
      ).resolves.toMatchObject({ status: 'declined' });
      expect(records.decide).toHaveBeenCalledWith(
        PAYMENT,
        expect.objectContaining({ status: 'declined', decidedBy: 'chi' }),
      );
      // Both votes were prepared without the close, so the rent comes back here.
      expect(chain.closePayment).toHaveBeenCalledWith(
        policies.shared.toBase58(),
        3n,
      );
    });

    it('keeps a settled decline even when taking the rent back fails', async () => {
      const { service, chain, records, members } = setup({ payments: [{}] });
      chain.readProposals.mockResolvedValue(
        new Map([[3n, proposal('Active')]]),
      );
      const { transactionBase64 } = await service.prepareDecline(
        'chi',
        GROUP,
        PAYMENT,
      );
      chain.readProposals.mockResolvedValue(
        new Map([
          [
            3n,
            proposal('Rejected', {
              rejected: [members[1].signer, members[2].signer],
            }),
          ],
        ]),
      );
      chain.closePayment.mockRejectedValue(new Error('rpc down'));
      await expect(
        service.submit('chi', GROUP, transactionBase64),
      ).resolves.toMatchObject({ status: 'declined' });
      expect(records.decide).toHaveBeenCalled();
    });

    it('does not let a member vote twice', async () => {
      const { service, chain, members, spend } = setup({ payments: [{}] });
      chain.readProposals.mockResolvedValue(
        new Map([[3n, proposal('Active', { rejected: [members[2].signer] })]]),
      );
      await expect(
        service.prepareApprove('chi', GROUP, PAYMENT),
      ).rejects.toMatchObject({ code: 'GROUP_ALREADY_DECIDED' });
      await expect(
        service.prepareDecline('chi', GROUP, PAYMENT),
      ).rejects.toMatchObject({ code: 'GROUP_ALREADY_DECIDED' });
      expect(spend.compile).not.toHaveBeenCalled();
    });
  });

  describe('reading a group', () => {
    it('settles waiting payments from the chain, crediting the member who voted', async () => {
      const second = '1c9b8d4e-2f3a-4b5c-8d7e-6f5a4b3c2d1e';
      const { service, chain, records, members } = setup({
        payments: [{}, { id: second, transactionIndex: 4n }],
      });
      chain.readProposals.mockResolvedValue(
        new Map([
          [
            3n,
            proposal('Executed', {
              approved: [members[0].signer, members[2].signer],
            }),
          ],
          [4n, proposal('Active', { approved: [members[0].signer] })],
        ]),
      );
      const detail = await service.get('bayo', GROUP);
      expect(chain.readProposals).toHaveBeenCalledWith(
        policies.shared.toBase58(),
        [3n, 4n],
      );
      expect(records.decide).toHaveBeenCalledTimes(1);
      expect(records.decide).toHaveBeenCalledWith(
        PAYMENT,
        expect.objectContaining({ status: 'sent', decidedBy: 'chi' }),
      );
      expect(detail.waiting.map((w) => w.id)).toEqual([second]);
      expect(detail.waiting[0].transactionIndex).toBe('4');
      expect(detail.waitingCount).toBe(1);
    });

    it('marks a rejected proposal declined, and leaves a closed one alone', async () => {
      const second = '1c9b8d4e-2f3a-4b5c-8d7e-6f5a4b3c2d1e';
      const { service, chain, records, members } = setup({
        payments: [{}, { id: second, transactionIndex: 4n }],
      });
      chain.readProposals.mockResolvedValue(
        new Map([
          [3n, proposal('Rejected', { rejected: [members[1].signer] })],
        ]),
      );
      const detail = await service.get('chi', GROUP);
      expect(records.decide).toHaveBeenCalledWith(
        PAYMENT,
        expect.objectContaining({ status: 'declined', decidedBy: 'bayo' }),
      );
      expect(detail.waiting.map((w) => w.id)).toEqual([second]);
    });

    it("shows the reader's own vote on a payment still waiting", async () => {
      const { service, chain, members } = setup({ payments: [{}] });
      chain.readProposals.mockResolvedValue(
        new Map([[3n, proposal('Active', { rejected: [members[2].signer] })]]),
      );
      const forChi = await service.get('chi', GROUP);
      expect(forChi.waiting).toEqual([
        expect.objectContaining({ id: PAYMENT, myVote: 'declined' }),
      ]);
      expect(forChi.waitingCount).toBe(0);
      const forBayo = await service.get('bayo', GROUP);
      expect(forBayo.waiting[0].myVote).toBeNull();
      expect(forBayo.waitingCount).toBe(1);
      const forAda = await service.get('ada', GROUP);
      expect(forAda.waitingCount).toBe(0);
    });

    it('leaves a payment the reader already voted on out of the group list count', async () => {
      const { service, chain, records, members } = setup({ payments: [{}] });
      records.waitingCounts.mockResolvedValue(new Map([[GROUP, 1]]));
      chain.readProposals.mockResolvedValue(
        new Map([[3n, proposal('Active', { rejected: [members[2].signer] })]]),
      );
      const listed = async (userId: string) =>
        (await service.list(userId)).groups[0]?.waitingCount;
      await expect(listed('chi')).resolves.toBe(0);
      await expect(listed('bayo')).resolves.toBe(1);
      records.waitingCounts.mockResolvedValue(new Map());
      chain.readProposals.mockClear();
      await expect(listed('ada')).resolves.toBe(0);
      expect(chain.readProposals).not.toHaveBeenCalled();
    });

    it('shows members in policy order with their signers', async () => {
      const { service, members } = setup();
      const detail = await service.get('bayo', GROUP);
      expect(detail.settingsAddress).toBe(addresses.settings.toBase58());
      expect(detail.members).toEqual(
        members.map((m) => ({
          userId: m.userId,
          name: m.userId === 'bayo' ? 'bayo' : null,
          isMe: m.userId === 'bayo',
          isCreator: m.userId === 'ada',
          position: m.position,
          signer: m.signer,
        })),
      );
    });

    it('reports the full limit once the day has rolled over', async () => {
      const { service, chain, spend } = setup();
      chain.readLimit.mockResolvedValue(limit(20_000_000n));
      spend.wouldSucceed.mockResolvedValue(true);
      await expect(service.get('bayo', GROUP)).resolves.toMatchObject({
        myRemainingTodayRaw: '50000000',
      });
      spend.wouldSucceed.mockResolvedValue(false);
      await expect(service.get('bayo', GROUP)).resolves.toMatchObject({
        myRemainingTodayRaw: '20000000',
      });
    });

    it('hides a group from someone outside it', async () => {
      const { service } = setup();
      await expect(service.get('eve', GROUP)).rejects.toMatchObject({
        code: 'GROUP_NOT_FOUND',
      });
    });

    it('lists balances read in one batch, missing accounts as zero', async () => {
      const { service, chain } = setup();
      chain.tokenBalances.mockResolvedValue(new Map());
      await expect(service.list('bayo')).resolves.toEqual({
        groups: [
          expect.objectContaining({
            id: GROUP,
            balanceRaw: '0',
            waitingCount: 0,
          }),
        ],
        movements: [],
        movementsCompleteAfter: null,
        canCreate: true,
      });
      expect(chain.tokenBalances).toHaveBeenCalledTimes(1);
    });

    it('says whether there is room to start another group, whatever others added them to', async () => {
      const { service, records } = setup();
      records.joinedCounts.mockResolvedValue(new Map([['bayo', 30]]));
      records.startedCount.mockResolvedValue(9);
      await expect(service.list('bayo')).resolves.toMatchObject({
        canCreate: true,
      });
      records.startedCount.mockResolvedValue(10);
      await expect(service.list('bayo')).resolves.toMatchObject({
        canCreate: false,
      });
    });

    it('opens a closed group again when money has reached it', async () => {
      const { service, records, chain } = setup();
      records.closedBefore.mockResolvedValue([
        { id: 'funded', vaultAddress: 'funded-vault' },
        { id: 'empty', vaultAddress: 'empty-vault' },
      ]);
      chain.tokenBalances.mockResolvedValue(new Map([['funded-vault', 1n]]));
      await service.list('bayo');
      expect(records.reopen.mock.calls).toEqual([['funded']]);
      expect(records.reopen.mock.invocationCallOrder[0]).toBeLessThan(
        records.forUser.mock.invocationCallOrder[0],
      );
    });

    it('says which groups have to be empty before someone can delete', async () => {
      const { service, records } = setup();
      const mustEmpty = async () =>
        (await service.list('bayo')).groups.map((g) => g.mustEmpty);
      await expect(mustEmpty()).resolves.toEqual([true]);
      records.vaultsToEmpty.mockResolvedValue([]);
      await expect(mustEmpty()).resolves.toEqual([false]);
    });

    it('lists the money moving in and out of the groups, for the balance chart', async () => {
      const { service, records } = setup();
      const at = new Date('2026-12-16T10:00:00.000Z');
      const completeAfter = new Date('2026-12-01T00:00:00.000Z');
      records.movements.mockResolvedValue({
        movements: [
          {
            groupId: GROUP,
            direction: 'out',
            amountRaw: 50_000_000n,
            counterparty: 'shop',
            at,
          },
        ],
        completeAfter,
      });
      const list = await service.list('bayo');
      expect(list.movements).toEqual([
        {
          groupId: GROUP,
          direction: 'out',
          amountRaw: '50000000',
          counterparty: 'shop',
          at: at.toISOString(),
        },
      ]);
      expect(list.movementsCompleteAfter).toBe(completeAfter.toISOString());
      expect(records.movements).toHaveBeenCalledWith(
        [expect.objectContaining({ id: GROUP })],
        expect.any(String),
        MOVEMENT_LIMIT,
      );
    });
  });

  describe('setting up', () => {
    it('hands the creator the first step not yet on chain, and finishes once all are', async () => {
      const { service, chain, records } = setup({ status: 'setting-up' });
      chain.readSetup.mockResolvedValue({
        policies: new Set(
          [...policies.limits, policies.shared].map((p) => p.toBase58()),
        ),
        membersAdded: false,
      });
      await expect(service.prepareSetup('ada', GROUP)).resolves.toMatchObject({
        done: false,
        step: 3,
        steps: 3,
      });
      chain.readSetup.mockResolvedValue({
        policies: new Set(),
        membersAdded: false,
      });
      await expect(service.prepareSetup('ada', GROUP)).resolves.toMatchObject({
        done: false,
        step: 1,
      });
      chain.readSetup.mockResolvedValue({
        policies: new Set(
          [...policies.limits, policies.shared].map((p) => p.toBase58()),
        ),
        membersAdded: true,
      });
      await expect(service.prepareSetup('ada', GROUP)).resolves.toEqual({
        done: true,
      });
      expect(records.activate).toHaveBeenCalledWith(GROUP, expect.any(Date));
    });

    it('adds the members only while each of them has room for another group', async () => {
      const { service, chain, records } = setup({ status: 'setting-up' });
      chain.readSetup.mockResolvedValue({
        policies: new Set(
          [...policies.limits, policies.shared].map((p) => p.toBase58()),
        ),
        membersAdded: false,
      });
      records.joinedCounts.mockResolvedValue(new Map([['bayo', 30]]));
      await expect(service.prepareSetup('ada', GROUP)).rejects.toMatchObject({
        code: 'GROUP_LIMIT',
        detail: { name: 'bayo' },
      });
      expect(records.joinedCounts).toHaveBeenCalledWith(
        expect.not.arrayContaining(['ada']),
      );

      chain.readSetup.mockResolvedValue({
        policies: new Set(),
        membersAdded: false,
      });
      await expect(service.prepareSetup('ada', GROUP)).resolves.toMatchObject({
        step: 1,
      });
    });

    it('checks the group was not changed outside Prydd before adding the members', async () => {
      const { service, chain, spend } = setup({ status: 'setting-up' });
      chain.readSetup.mockResolvedValue({
        policies: new Set(
          [...policies.limits, policies.shared].map((p) => p.toBase58()),
        ),
        membersAdded: false,
      });
      chain.checkAccounts.mockResolvedValue(
        'Policy is not the one setup creates',
      );
      await expect(service.prepareSetup('ada', GROUP)).rejects.toMatchObject({
        code: 'GROUP_SETUP_INVALID',
      });
      expect(chain.checkAccounts).toHaveBeenCalledWith(
        expect.objectContaining({
          settings: addresses.settings,
          dailyLimit: 50_000_000n,
        }),
        false,
      );
      expect(spend.compile).not.toHaveBeenCalled();
    });

    it('does not finish a group changed outside Prydd', async () => {
      const { service, chain, records } = setup({ status: 'setting-up' });
      chain.readSetup.mockResolvedValue({
        policies: new Set(
          [...policies.limits, policies.shared].map((p) => p.toBase58()),
        ),
        membersAdded: true,
      });
      chain.checkAccounts.mockResolvedValue(
        "The group's signers are not its members",
      );
      await expect(service.prepareSetup('ada', GROUP)).rejects.toMatchObject({
        code: 'GROUP_SETUP_INVALID',
      });
      expect(chain.checkAccounts).toHaveBeenCalledWith(expect.anything(), true);
      expect(records.activate).not.toHaveBeenCalled();
    });

    it('does not open a group changed between preparing its last step and sending it', async () => {
      const { service, chain, records } = setup({ status: 'setting-up' });
      chain.readSetup.mockResolvedValue({
        policies: new Set(
          [...policies.limits, policies.shared].map((p) => p.toBase58()),
        ),
        membersAdded: false,
      });
      const last = await service.prepareSetup('ada', GROUP);
      if (last.done) throw new Error('expected the last step');
      expect(last.step).toBe(last.steps);

      // The creator adds a policy of their own before sending the last step.
      chain.checkAccounts.mockResolvedValue('An extra policy is on the group');
      await expect(
        service.submit('ada', GROUP, last.transactionBase64),
      ).rejects.toMatchObject({ code: 'GROUP_SETUP_INVALID' });
      expect(chain.checkAccounts).toHaveBeenLastCalledWith(
        expect.anything(),
        true,
      );
      expect(records.activate).not.toHaveBeenCalled();

      chain.checkAccounts.mockResolvedValue(null);
      await expect(
        service.submit('ada', GROUP, last.transactionBase64),
      ).resolves.toEqual({ signature: 'landed' });
      expect(records.activate).toHaveBeenCalledWith(GROUP, expect.any(Date));
      expect(chain.sign).toHaveBeenCalledTimes(1);
    });

    it('is the creator’s alone', async () => {
      const { service } = setup({ status: 'setting-up' });
      await expect(service.prepareSetup('bayo', GROUP)).rejects.toMatchObject({
        code: 'GROUP_NOT_CREATOR',
      });
    });
  });

  describe('what the phone checks', () => {
    const terms = (member: GroupMember) => ({
      feePayer: new PublicKey(FEE_PAYER),
      signer: new PublicKey(member.signer),
      settings: addresses.settings,
      personalVault: Keypair.generate().publicKey,
      seats: 3,
    });
    const paymentTerms = (destination: string, amount: bigint) => ({
      mint: USDC,
      tokenProgram: TOKEN_PROGRAM_ID,
      decimals: 6,
      amount,
      destination: new PublicKey(destination),
    });

    it('passes every setup step', async () => {
      const { service, chain, members } = setup({
        status: 'setting-up',
        realCompile: true,
      });
      const all = [...policies.limits, policies.shared].map((p) =>
        p.toBase58(),
      );
      for (const [step, present] of [
        [1, []],
        [2, all.slice(0, 3)],
        [3, all],
      ] as const) {
        chain.readSetup.mockResolvedValue({
          policies: new Set(present),
          membersAdded: false,
        });
        const prepared = await service.prepareSetup('ada', GROUP);
        expect(prepared).toMatchObject({ done: false, step });
        expect(
          checkGroupMessage(
            (prepared as { transactionBase64: string }).transactionBase64,
            {
              ...terms(members[0]),
              kind: 'setup',
              members: members.map((m) => ({
                signer: new PublicKey(m.signer),
              })),
              dailyLimit: 50_000_000n,
              mint: USDC,
            },
          ),
        ).toBeNull();
      }
    });

    it('passes a payment alone, opening the recipient account', async () => {
      const { service, spend, members, recipient } = setup({
        realCompile: true,
      });
      spend.createDestinationTokenAccount.mockResolvedValue(openFor(recipient));
      const { transactionBase64 } = await service.preparePayment(
        'bayo',
        GROUP,
        pay('1000000'),
      );
      expect(
        checkGroupMessage(transactionBase64, {
          ...terms(members[1]),
          ...paymentTerms(recipient, 1_000_000n),
          kind: 'alone',
          memberIndex: 1,
        }),
      ).toBeNull();
    });

    it('passes a proposal', async () => {
      const { service, chain, members, recipient } = setup({
        realCompile: true,
      });
      chain.readLimit.mockResolvedValue(limit(0n));
      const { transactionBase64, transactionIndex } =
        await service.preparePayment('bayo', GROUP, pay('400000000'));
      expect(
        checkGroupMessage(transactionBase64, {
          ...terms(members[1]),
          ...paymentTerms(recipient, 400_000_000n),
          kind: 'propose',
          transactionIndex: BigInt(transactionIndex!),
        }),
      ).toBeNull();
    });

    it('passes an approval and a decline of what was proposed', async () => {
      const recipient = key();
      const { service, members } = setup({
        payments: [{ destination: recipient }],
        realCompile: true,
      });
      const approve = await service.prepareApprove('chi', GROUP, PAYMENT);
      const proposed = groupPaymentMessage(
        addresses,
        groupPaymentTransfers({
          addresses,
          ...paymentTerms(recipient, 400_000_000n),
        }),
      );
      expect(
        checkGroupMessage(approve.transactionBase64, {
          ...terms(members[2]),
          ...paymentTerms(recipient, 400_000_000n),
          kind: 'approve',
          transactionIndex: 3n,
          proposed,
        }),
      ).toBeNull();
      const decline = await service.prepareDecline('chi', GROUP, PAYMENT);
      expect(
        checkGroupMessage(decline.transactionBase64, {
          ...terms(members[2]),
          kind: 'decline',
          transactionIndex: 3n,
        }),
      ).toBeNull();
    });

    it('passes an approval that opens the recipient account again', async () => {
      const recipient = key();
      const { service, spend, members } = setup({
        payments: [{ destination: recipient }],
        realCompile: true,
      });
      spend.createDestinationTokenAccount.mockResolvedValue(openFor(recipient));
      const approve = await service.prepareApprove('chi', GROUP, PAYMENT);
      expect(
        checkGroupMessage(approve.transactionBase64, {
          ...terms(members[2]),
          ...paymentTerms(recipient, 400_000_000n),
          kind: 'approve',
          transactionIndex: 3n,
          proposed: groupPaymentMessage(
            addresses,
            groupPaymentTransfers({
              addresses,
              ...paymentTerms(recipient, 400_000_000n),
            }),
          ),
        }),
      ).toBeNull();
    });

    it('passes the decline that settles a payment and closes it', async () => {
      const { service, chain, members } = setup({
        payments: [{}],
        realCompile: true,
      });
      chain.readProposals.mockResolvedValue(
        new Map([[3n, proposal('Active', { rejected: [members[1].signer] })]]),
      );
      const decline = await service.prepareDecline('chi', GROUP, PAYMENT);
      expect(
        checkGroupMessage(decline.transactionBase64, {
          ...terms(members[2]),
          kind: 'decline',
          transactionIndex: 3n,
        }),
      ).toBeNull();
    });
  });
  describe('leaving', () => {
    const nowSeconds = () => BigInt(Math.floor(Date.now() / 1000));
    const approvedAt = (secondsAgo: number, signers: string[]) =>
      proposal('Approved', {
        approved: signers,
        statusTimestamp: nowSeconds() - BigInt(secondsAgo),
      });

    it('asks to leave with a settings change at the next index', async () => {
      const { service, compiled, members } = setup();
      const prepared = await service.prepareLeave('chi', GROUP);
      expect(prepared).toMatchObject({
        closed: false,
        transactionIndex: '10',
      });
      expect(compiled[0].instructions).toEqual(
        buildLeaveGroup({
          addresses,
          members: members.map((m) => new PublicKey(m.signer)),
          leaver: new PublicKey(members[2].signer),
          leaverSeed: 3n,
          sharedSeed: 4n,
          mint: USDC,
          transactionIndex: 10n,
          rentPayer: new PublicKey(FEE_PAYER),
        }),
      );
    });

    it('refuses a second leave while one waits', async () => {
      const { service } = setup({ leave: {} });
      await expect(service.prepareLeave('ada', GROUP)).rejects.toMatchObject({
        code: 'GROUP_LEAVE_PENDING',
        message:
          'Someone is already leaving this group. Try again once they have.',
      });
      await expect(service.prepareLeave('chi', GROUP)).rejects.toMatchObject({
        code: 'GROUP_LEAVE_PENDING',
        message: "You're already leaving this group.",
      });
    });

    it('refuses when the chain has other signers than the members', async () => {
      const { service, chain, members } = setup();
      chain.readSettings.mockResolvedValue({
        timeLockSeconds: DAY,
        transactionIndex: 9n,
        staleTransactionIndex: 0n,
        signers: [...members.slice(0, 2), { signer: key() }].map((m) => ({
          key: new PublicKey(m.signer),
          permissions: { mask: 7 },
        })),
        policySeed: 4n,
      });
      await expect(service.prepareLeave('chi', GROUP)).rejects.toMatchObject({
        code: 'GROUP_CHANGED',
      });
    });

    it('stops asking after three leaves in a group or five in all came to nothing', async () => {
      for (const asked of [
        { group: 3, user: 0 },
        { group: 0, user: 5 },
      ]) {
        const { service, records, chain, compiled } = setup();
        const prepared = await service.prepareLeave('chi', GROUP);
        records.leavesAskedSince.mockResolvedValue(asked);
        records.reserveLeave.mockResolvedValue(false);
        await expect(
          service.submit(
            'chi',
            GROUP,
            (prepared as { transactionBase64: string }).transactionBase64,
          ),
        ).rejects.toMatchObject({ code: 'GROUP_LEAVE_LIMIT' });
        expect(chain.sign).not.toHaveBeenCalled();
        compiled.length = 0;
        await expect(service.prepareLeave('chi', GROUP)).rejects.toMatchObject({
          code: 'GROUP_LEAVE_LIMIT',
        });
        expect(compiled).toHaveLength(0);
      }
    });

    it('saves what emptied a group as sent before closing it', async () => {
      const { service, records, chain, members } = setup({
        balance: 0n,
        payments: [{ transactionIndex: 3n }],
      });
      records.members.mockResolvedValue(members.slice(0, 2));
      chain.readProposals.mockResolvedValue(
        new Map([
          [
            3n,
            proposal('Executed', {
              approved: [members[0].signer, members[1].signer],
            }),
          ],
        ]),
      );
      await service.prepareLeave('bayo', GROUP);
      expect(records.decide).toHaveBeenCalledWith(
        PAYMENT,
        expect.objectContaining({ status: 'sent', decidedBy: 'bayo' }),
      );
      expect(records.decide.mock.invocationCallOrder[0]).toBeLessThan(
        records.close.mock.invocationCallOrder[0],
      );
    });

    it('reads every missing payment before closing and writes off none it cannot tell', async () => {
      const payments = [3n, 4n, 5n, 6n, 7n].map((transactionIndex) => ({
        id: `payment-${transactionIndex}`,
        transactionIndex,
      }));
      const { service, records, chain, members } = setup({
        balance: 0n,
        payments,
      });
      records.members.mockResolvedValue(members.slice(0, 2));
      chain.readProposals.mockResolvedValue(
        new Map([[7n, proposal('Active', { approved: [members[0].signer] })]]),
      );
      chain.closedPayment.mockImplementation((_policy: string, index: bigint) =>
        Promise.resolve(index === 6n ? 'executed' : null),
      );
      await service.prepareLeave('bayo', GROUP);
      expect(records.decide).toHaveBeenCalledTimes(1);
      expect(records.decide).toHaveBeenCalledWith(
        'payment-6',
        expect.objectContaining({ status: 'sent' }),
      );
      expect(records.close).toHaveBeenCalledWith(GROUP, expect.any(Date), [
        'payment-3',
        'payment-4',
        'payment-5',
        'payment-7',
      ]);
    });

    it('sends nothing prepared before the group closed', async () => {
      const { service, records, chain } = setup({
        payments: [{ transactionIndex: 3n }],
      });
      const prepared = await service.prepareApprove('bayo', GROUP, PAYMENT);
      const group = await records.find(GROUP);
      records.find.mockResolvedValue({ ...group!, status: 'closed' });
      await expect(
        service.submit('bayo', GROUP, prepared.transactionBase64),
      ).rejects.toMatchObject({ code: 'GROUP_NOT_FOUND' });
      expect(chain.sign).not.toHaveBeenCalled();
    });

    it('closes an empty group of two without a signature', async () => {
      const { service, records, members, compiled } = setup({ balance: 0n });
      records.members.mockResolvedValue(members.slice(0, 2));
      await expect(service.prepareLeave('bayo', GROUP)).resolves.toEqual({
        closed: true,
      });
      expect(records.close).toHaveBeenCalledWith(GROUP, expect.any(Date), []);
      expect(compiled).toHaveLength(0);
    });

    it('keeps a group of two open while it holds money', async () => {
      const { service, records, members } = setup({ balance: 1n });
      records.members.mockResolvedValue(members.slice(0, 2));
      await expect(service.prepareLeave('bayo', GROUP)).rejects.toMatchObject({
        code: 'GROUP_LEAVE_NOT_EMPTY',
      });
      expect(records.close).not.toHaveBeenCalled();
    });

    it('lets someone else confirm, and only once', async () => {
      const { service, compiled, members, chain } = setup({ leave: {} });
      await service.prepareConfirmLeave('ada', GROUP);
      expect(compiled[0].instructions).toEqual([
        buildConfirmLeave({
          addresses,
          transactionIndex: 10n,
          signer: new PublicKey(members[0].signer),
        }),
      ]);
      await expect(
        service.prepareConfirmLeave('chi', GROUP),
      ).rejects.toMatchObject({ code: 'GROUP_OWN_LEAVE' });
      chain.readSettingsProposal.mockResolvedValue(
        approvedAt(60, [members[2].signer, members[1].signer]),
      );
      await expect(
        service.prepareConfirmLeave('ada', GROUP),
      ).rejects.toMatchObject({ code: 'GROUP_ALREADY_DECIDED' });
    });

    it('has nothing to confirm when no one is leaving', async () => {
      const { service } = setup();
      await expect(
        service.prepareConfirmLeave('ada', GROUP),
      ).rejects.toMatchObject({ code: 'GROUP_LEAVE_NOT_FOUND' });
    });

    it('carries out a confirmed leave only after the time lock', async () => {
      const { service, compiled, members, chain } = setup({ leave: {} });
      await expect(
        service.prepareFinishLeave('ada', GROUP),
      ).rejects.toMatchObject({ code: 'GROUP_LEAVE_NOT_READY' });
      chain.readSettingsProposal.mockResolvedValue(
        approvedAt(DAY - 600, [members[2].signer, members[1].signer]),
      );
      await expect(
        service.prepareFinishLeave('ada', GROUP),
      ).rejects.toMatchObject({ code: 'GROUP_LEAVE_NOT_READY' });
      chain.readSettingsProposal.mockResolvedValue(
        approvedAt(DAY + 120, [members[2].signer, members[1].signer]),
      );
      await expect(
        service.prepareFinishLeave('chi', GROUP),
      ).resolves.toMatchObject({ done: false });
      expect(compiled[0].instructions).toEqual(
        buildFinishLeave({
          addresses,
          transactionIndex: 10n,
          signer: new PublicKey(members[2].signer),
          leaverSeed: 3n,
          sharedSeed: 4n,
          rentCollector: new PublicKey(FEE_PAYER),
        }),
      );
    });

    it('is done when no leave waits', async () => {
      const { service } = setup();
      await expect(service.prepareFinishLeave('ada', GROUP)).resolves.toEqual({
        done: true,
      });
    });

    it("shows a leave waiting for this member's confirmation", async () => {
      const { service } = setup({ leave: {} });
      const forAda = await service.get('ada', GROUP);
      expect(forAda.leaving).toMatchObject({
        member: { userId: 'chi', isMe: false },
        transactionIndex: '10',
        readyAt: null,
      });
      expect(forAda.waitingCount).toBe(1);
      expect(forAda).toMatchObject({ seats: 3, memberCount: 3 });
      const forChi = await service.get('chi', GROUP);
      expect(forChi.leaving?.member.isMe).toBe(true);
      expect(forChi.waitingCount).toBe(0);
    });

    it('records who confirmed when the chain shows it first', async () => {
      const { service, chain, records, members } = setup({ leave: {} });
      const confirmed = approvedAt(60, [members[2].signer, members[0].signer]);
      chain.readSettingsProposal.mockResolvedValue(confirmed);
      const detail = await service.get('bayo', GROUP);
      expect(detail.leaving?.readyAt).toBe(
        new Date(
          (Number(confirmed.statusTimestamp) + DAY) * 1000 + 60_000,
        ).toISOString(),
      );
      expect(detail.waitingCount).toBe(0);
      expect(records.confirmLeave).toHaveBeenCalledWith(
        LEAVE,
        'ada',
        expect.any(Date),
      );
    });

    it("counts a leave as done once the leaver's key is off the Account", async () => {
      const { service, chain, records, members } = setup({
        leave: {},
        payments: [{ status: 'waiting', transactionIndex: 3n }],
      });
      chain.readSettings.mockResolvedValue({
        timeLockSeconds: DAY,
        transactionIndex: 10n,
        staleTransactionIndex: 10n,
        signers: members.slice(0, 2).map((m) => ({
          key: new PublicKey(m.signer),
          permissions: { mask: 7 },
        })),
        policySeed: 4n,
      });
      chain.readStaleIndex.mockResolvedValue(5n);
      chain.readProposals.mockResolvedValue(
        new Map([[3n, proposal('Active', { approved: [members[0].signer] })]]),
      );
      const detail = await service.get('ada', GROUP);
      expect(records.finishLeave).toHaveBeenCalledWith(
        expect.objectContaining({ id: LEAVE }),
        expect.any(Date),
      );
      expect(detail.leaving).toBeNull();
      expect(detail.memberCount).toBe(2);
      await new Promise((resolve) => setImmediate(resolve));
      expect(chain.closePayment).toHaveBeenCalledWith(
        policies.shared.toBase58(),
        3n,
      );
      await expect(service.get('chi', GROUP)).rejects.toMatchObject({
        code: 'GROUP_NOT_FOUND',
      });
    });

    it('voids a leave whose change ended any other way', async () => {
      for (const ended of [
        { proposal: proposal('Rejected'), stale: 0n },
        { proposal: proposal('Active'), stale: 10n },
      ]) {
        const { service, chain, records } = setup({ leave: {} });
        chain.readSettingsProposal.mockResolvedValue(ended.proposal);
        chain.readSettings.mockResolvedValue({
          ...(await chain.readSettings()),
          staleTransactionIndex: ended.stale,
        });
        const detail = await service.get('ada', GROUP);
        expect(records.voidLeave).toHaveBeenCalledWith(LEAVE, expect.any(Date));
        expect(detail.leaving).toBeNull();
      }
    });

    it('gives a just-recorded leave time to show on chain', async () => {
      const fresh = setup({ leave: { requestedAt: new Date() } });
      fresh.chain.readSettingsProposal.mockResolvedValue(null);
      await fresh.service.get('ada', GROUP);
      expect(fresh.records.voidLeave).not.toHaveBeenCalled();

      const old = setup({ leave: { requestedAt: new Date(0) } });
      old.chain.readSettingsProposal.mockResolvedValue(null);
      await old.service.get('ada', GROUP);
      expect(old.records.voidLeave).toHaveBeenCalled();
    });

    it('lists when a leave can be carried out, and drops a group the caller left', async () => {
      const { service, chain, members } = setup({ leave: {} });
      const confirmed = approvedAt(60, [members[2].signer, members[0].signer]);
      chain.readSettingsProposal.mockResolvedValue(confirmed);
      const { groups } = await service.list('bayo');
      expect(groups[0].leavingReadyAt).toBe(
        new Date(
          (Number(confirmed.statusTimestamp) + DAY) * 1000 + 60_000,
        ).toISOString(),
      );

      chain.readSettings.mockResolvedValue({
        ...(await chain.readSettings()),
        signers: members.slice(0, 2).map((m) => ({
          key: new PublicKey(m.signer),
          permissions: { mask: 7 },
        })),
      });
      await expect(service.list('chi')).resolves.toEqual({
        groups: [],
        movements: [],
        movementsCompleteAfter: null,
        canCreate: true,
      });
    });

    it('records each step once it lands', async () => {
      const { service, records, chain, members } = setup({ leave: {} });
      chain.readSettingsProposal.mockResolvedValue(
        approvedAt(DAY + 120, [members[2].signer, members[0].signer]),
      );
      const finish = await service.prepareFinishLeave('bayo', GROUP);
      await service.submit(
        'bayo',
        GROUP,
        (finish as { transactionBase64: string }).transactionBase64,
      );
      expect(records.finishLeave).toHaveBeenCalledWith(
        expect.objectContaining({ id: LEAVE }),
        expect.any(Date),
      );

      const asking = setup();
      const request = await asking.service.prepareLeave('chi', GROUP);
      await asking.service.submit(
        'chi',
        GROUP,
        (request as { transactionBase64: string }).transactionBase64,
      );
      expect(asking.records.insertLeave).toHaveBeenCalledWith(
        expect.objectContaining({
          groupId: GROUP,
          userId: 'chi',
          transactionIndex: 10n,
        }),
      );
      expect(asking.transfers.requirePaymentPresence).not.toHaveBeenCalled();

      const confirming = setup({ leave: {} });
      const confirm = await confirming.service.prepareConfirmLeave(
        'ada',
        GROUP,
      );
      await confirming.service.submit('ada', GROUP, confirm.transactionBase64);
      expect(confirming.records.confirmLeave).toHaveBeenCalledWith(
        LEAVE,
        'ada',
        expect.any(Date),
      );
    });

    it('keeps a payment sent just before the leave as sent', async () => {
      const { service, records, chain, members } = setup({
        payments: [{ status: 'waiting', transactionIndex: 3n }],
      });
      records.members.mockResolvedValue(members.slice(0, 2));
      const order: string[] = [];
      chain.readStaleIndex.mockImplementation(() => {
        order.push('stale');
        return Promise.resolve(5n);
      });
      chain.readProposals.mockImplementation(() => {
        order.push('proposals');
        return Promise.resolve(
          new Map([
            [
              3n,
              proposal('Executed', {
                approved: [members[0].signer, members[1].signer],
              }),
            ],
          ]),
        );
      });
      await service.get('ada', GROUP);
      expect(order).toEqual(['stale', 'proposals']);
      expect(records.decide).toHaveBeenCalledWith(
        PAYMENT,
        expect.objectContaining({ status: 'sent', decidedBy: 'bayo' }),
      );
    });

    it('cancels a stale payment whose proposal is already closed', async () => {
      const { service, records, chain, members } = setup({
        payments: [{ status: 'waiting', transactionIndex: 3n }],
      });
      records.members.mockResolvedValue(members.slice(0, 2));
      chain.readStaleIndex.mockResolvedValue(5n);
      chain.closedPayment.mockResolvedValue('unexecuted');
      const detail = await service.get('ada', GROUP);
      expect(records.decide).toHaveBeenCalledWith(
        PAYMENT,
        expect.objectContaining({ status: 'cancelled', decidedBy: null }),
      );
      expect(detail.waiting).toHaveLength(0);
      expect(chain.closePayment).not.toHaveBeenCalled();
    });

    it.each([5n, 0n])(
      'records a payment that went out unseen as sent (stale index %s)',
      async (stale) => {
        const { service, records, chain, members } = setup({
          payments: [{ status: 'waiting', transactionIndex: 3n }],
        });
        records.members.mockResolvedValue(members.slice(0, 2));
        chain.readStaleIndex.mockResolvedValue(stale);
        chain.closedPayment.mockResolvedValue('executed');
        const detail = await service.get('ada', GROUP);
        expect(records.decide).toHaveBeenCalledWith(
          PAYMENT,
          expect.objectContaining({ status: 'sent' }),
        );
        expect(detail.waiting).toHaveLength(0);
      },
    );

    it('keeps a payment waiting while its history cannot say how it ended', async () => {
      const { service, records, chain, members } = setup({
        payments: [{ status: 'waiting', transactionIndex: 3n }],
      });
      records.members.mockResolvedValue(members.slice(0, 2));
      chain.readStaleIndex.mockResolvedValue(5n);
      const detail = await service.get('ada', GROUP);
      expect(records.decide).not.toHaveBeenCalled();
      expect(detail.waiting).toHaveLength(1);
    });

    it('reads few unclear histories at a time, and each less often', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      try {
        const { service, chain, members, records } = setup({
          payments: [3n, 4n, 5n, 6n].map((transactionIndex) => ({
            id: `payment-${transactionIndex}`,
            status: 'waiting' as const,
            transactionIndex,
          })),
        });
        records.members.mockResolvedValue(members.slice(0, 2));
        const reads = async () => {
          chain.closedPayment.mockClear();
          await service.get('ada', GROUP);
          return (chain.closedPayment.mock.calls as [string, bigint][]).map(
            ([, index]) => index,
          );
        };
        expect(await reads()).toEqual([3n, 4n, 5n]);
        expect(await reads()).toEqual([6n]);
        expect(await reads()).toEqual([]);
        jest.advanceTimersByTime(10_000);
        expect(await reads()).toEqual([3n, 4n, 5n]);
        jest.advanceTimersByTime(10_000);
        expect(await reads()).toEqual([6n]);
        jest.advanceTimersByTime(10_000);
        chain.closedPayment.mockResolvedValue('executed');
        expect(await reads()).toEqual([3n, 4n, 5n]);
        expect(records.decide).toHaveBeenCalledTimes(3);
      } finally {
        jest.useRealTimers();
      }
    });

    it('cancels a payment the leave made stale', async () => {
      const { service, records, chain, members } = setup({
        payments: [{ status: 'waiting', transactionIndex: 3n }],
      });
      records.members.mockResolvedValue(members.slice(0, 2));
      chain.readProposals.mockResolvedValue(
        new Map([[3n, proposal('Active', { approved: [members[0].signer] })]]),
      );
      chain.readStaleIndex.mockResolvedValue(5n);
      const detail = await service.get('ada', GROUP);
      expect(records.decide).toHaveBeenCalledWith(
        PAYMENT,
        expect.objectContaining({ status: 'cancelled', decidedBy: null }),
      );
      expect(detail.waiting).toHaveLength(0);
    });
  });
});
