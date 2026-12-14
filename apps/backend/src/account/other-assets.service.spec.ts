import type { ConfigService } from '@nestjs/config';
import { getBase58Decoder } from '@solana/kit';
import {
  Keypair,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
  type TransactionInstruction,
} from '@solana/web3.js';
import {
  deriveAccountAddresses,
  derivePolicyAddress,
  describeTransaction,
} from '@prydd/smart-account';

import type { AccountEventsService } from '../activity/account-events.service';
import { InMemoryPreparedTxStore } from '../prepared/prepared-tx.memory';
import type { RecoveryService } from '../recovery/recovery.service';
import { OtherAssetsError } from './account.errors';
import type {
  ProposalState,
  ProvisioningChain,
  SquadsAccountRow,
  SquadsAccountStore,
} from './account.interface';
import { OtherAssetsService } from './other-assets.service';

const USER = 'user-1';
const ADDRESSES = deriveAccountAddresses(42n);
const PRIMARY = Keypair.generate();
const APPROVAL = Keypair.generate();
const AUTHORITY = Keypair.generate().publicKey;
const GUARD = Keypair.generate();
const SETTLEMENT_OWNER = Keypair.generate();
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const DAY = 24 * 60 * 60;
const secret = (key: Keypair) => getBase58Decoder().decode(key.secretKey);

function proposal(over: Partial<ProposalState> = {}): ProposalState {
  return {
    approved: [PRIMARY.publicKey.toBase58(), APPROVAL.publicKey.toBase58()],
    rejected: [],
    cancelled: [],
    settled: false,
    status: 'Approved',
    statusTimestamp: BigInt(Math.floor(Date.now() / 1000)),
    ...over,
  };
}

function setUp({
  enabled = true,
  cluster = 'mainnet',
  row = {} as Partial<SquadsAccountRow>,
  /** The policies on the Account, by seed. */
  policies = [1n, 2n],
  policySeed = 2n,
  proposals = {} as Record<string, ProposalState | null>,
} = {}) {
  const state = {
    policies,
    proposals,
    account: {
      userId: USER,
      settingsSeed: 42n,
      settingsAddress: ADDRESSES.settings.toBase58(),
      vaultAddress: ADDRESSES.vault.toBase58(),
      primarySigner: PRIMARY.publicKey.toBase58(),
      approvalSigner: APPROVAL.publicKey.toBase58(),
      approvalSubOrgId: 'suborg-1',
      ...row,
    } as SquadsAccountRow,
  };
  const recorded: string[] = [];
  const store = {
    findByUserId: () => Promise.resolve(state.account),
    updateByUserId: (_userId: string, patch: Partial<SquadsAccountRow>) => {
      state.account = { ...state.account, ...patch };
      return Promise.resolve(state.account);
    },
    withUserLock: <T>(_userId: string, fn: () => Promise<T>) => fn(),
  } as unknown as SquadsAccountStore;
  const chain = {
    rentPayer: AUTHORITY.toBase58(),
    readSettings: () =>
      Promise.resolve({
        timeLockSeconds: DAY,
        transactionIndex: 7n,
        policySeed,
        signers: [],
      }),
    policyExists: (_settings: string, seed: bigint) =>
      Promise.resolve(state.policies.includes(seed)),
    readProposal: (_settings: string, index: bigint) =>
      Promise.resolve(state.proposals[index.toString()] ?? null),
    compile: ({ instructions }: { instructions: TransactionInstruction[] }) => {
      const message = new TransactionMessage({
        payerKey: AUTHORITY,
        recentBlockhash: 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k',
        instructions,
      }).compileToV0Message();
      return Promise.resolve({
        unsignedTxBase64: Buffer.from(
          new VersionedTransaction(message).serialize(),
        ).toString('base64'),
        messageBase64: Buffer.from(message.serialize()).toString('base64'),
        blockhash: 'hash',
        lastValidBlockHeight: 1,
      });
    },
  } as unknown as ProvisioningChain;
  const events = {
    recordSettingsChangeStaged: (_u: string, p: { change?: string }) => {
      recorded.push(`staged:${p.change}`);
      return Promise.resolve(null);
    },
    recordSettingsChangeExecuted: () => {
      recorded.push('executed');
      return Promise.resolve(null);
    },
    recordSettingsChangeRejected: () => {
      recorded.push('rejected');
      return Promise.resolve(null);
    },
  } as unknown as AccountEventsService;
  const values: Record<string, unknown> = {
    CHECKOUT_SWAP_ENABLED: enabled,
    SOLANA_CLUSTER: cluster,
    EXPO_PUBLIC_USDC_MINT_ADDRESS: USDC,
    CHECKOUT_GUARD_SECRET_KEY: secret(GUARD),
    CHECKOUT_SETTLEMENT_OWNER_SECRET_KEY: secret(SETTLEMENT_OWNER),
  };
  const config = {
    get: (key: string) => values[key],
    getOrThrow: (key: string) => values[key],
  } as unknown as ConfigService;
  const service = new OtherAssetsService(
    store,
    chain,
    {
      pendingChange: () => Promise.resolve(null),
    } as unknown as RecoveryService,
    events,
    new InMemoryPreparedTxStore(),
    config,
  );
  return { service, state, recorded };
}

describe('OtherAssetsService', () => {
  it.each([
    ['the feature is switched off', { enabled: false }],
    ['the cluster has no venues', { cluster: 'devnet' }],
  ])('shows nothing and starts nothing while %s', async (_, over) => {
    const { service, state, recorded } = setUp(over);
    await expect(service.availability(USER)).resolves.toEqual({
      state: 'unavailable',
    });
    await expect(service.start(USER)).rejects.toBeInstanceOf(OtherAssetsError);
    expect(state.account.pendingOtherAssetsChangeIndex).toBeUndefined();
    expect(recorded).toEqual([]);
  });

  it('is ready on an Account that signed up with the policy', async () => {
    const { service } = setUp({ policies: [1n, 2n, 3n], policySeed: 3n });
    await expect(service.availability(USER)).resolves.toEqual({
      state: 'ready',
    });
  });

  it('never takes a Spending Limit at the same seed for the policy', async () => {
    const { service } = setUp({
      row: { spendingLimitPolicySeed: 3n },
      policies: [2n, 3n],
      policySeed: 3n,
    });
    await expect(service.availability(USER)).resolves.toEqual({ state: 'off' });
  });

  it('stages exactly one policy, approved by both keys at once', async () => {
    const { service, state, recorded } = setUp();
    const plan = await service.start(USER);

    expect(plan).toMatchObject({
      step: 'stage',
      changeIndex: '8',
      needsApprovalSignature: true,
    });
    expect(recorded).toEqual(['staged:other_assets']);
    expect(state.account).toMatchObject({
      pendingOtherAssetsChangeIndex: '8',
      checkoutSwapPolicySeed: 3n,
    });

    const described = describeTransaction(plan.unsignedTxBase64!, {
      addresses: ADDRESSES,
    });
    if (described.kind !== 'settings') throw new Error(described.kind);
    expect(described.votes).toHaveLength(2);
    const [action, ...others] = described.actions;
    expect(others).toEqual([]);
    if (
      action.kind !== 'policy-create' ||
      action.terms.kind !== 'program-interaction'
    ) {
      throw new Error('not a policy being created');
    }
    expect(action.seed).toBe(3n);
    expect(action.terms.signers.map(String)).toEqual([
      PRIMARY.publicKey.toBase58(),
      GUARD.publicKey.toBase58(),
    ]);
    expect(action.terms.checkoutSwap?.settlementMint.toBase58()).toBe(USDC);
  });

  it('takes the next free seed when an earlier limit used the usual one', async () => {
    const { service, state } = setUp({
      row: { spendingLimitPolicySeed: 3n },
      policies: [2n, 3n],
      policySeed: 3n,
    });
    const plan = await service.start(USER);
    expect(state.account.checkoutSwapPolicySeed).toBe(4n);

    state.proposals['8'] = proposal({
      statusTimestamp: BigInt(Math.floor(Date.now() / 1000) - DAY - 5),
    });
    const execute = await service.next(USER);
    expect(execute.step).toBe('execute');
    const keys = VersionedTransaction.deserialize(
      Buffer.from(execute.unsignedTxBase64!, 'base64'),
    ).message.staticAccountKeys.map(String);
    expect(keys).toContain(
      derivePolicyAddress(new PublicKey(ADDRESSES.settings), 4n).toBase58(),
    );
    expect(plan.changeIndex).toBe('8');
  });

  it('refuses while a first Spending Limit waits for the same seed', async () => {
    const { service, recorded } = setUp({
      row: {
        pendingSpendingLimitChangeIndex: '7',
        pendingSpendingLimitCreating: true,
        pendingSpendingLimitPolicySeed: 3n,
      },
      proposals: { '7': proposal() },
    });
    await expect(service.start(USER)).rejects.toThrow('already waiting');
    expect(recorded).toEqual([]);
  });

  it('starts beside a Spending Limit that is only changing amount', async () => {
    const { service } = setUp({
      row: {
        pendingSpendingLimitChangeIndex: '7',
        pendingSpendingLimitCreating: false,
        pendingSpendingLimitPolicySeed: 1n,
      },
      proposals: { '7': proposal() },
    });
    await expect(service.start(USER)).resolves.toMatchObject({ step: 'stage' });
  });

  it('keeps the seed once the policy is there', async () => {
    const { service, state, recorded } = setUp({
      row: { pendingOtherAssetsChangeIndex: '8', checkoutSwapPolicySeed: 4n },
      policies: [2n, 3n, 4n],
      proposals: { '8': proposal({ settled: true, status: 'Executed' }) },
    });
    await expect(service.availability(USER)).resolves.toEqual({
      state: 'ready',
    });
    expect(state.account).toMatchObject({
      pendingOtherAssetsChangeIndex: null,
      checkoutSwapPolicySeed: 4n,
    });
    expect(recorded).toEqual(['executed']);
  });

  it('gives the seed back when the change was rejected', async () => {
    const { service, state, recorded } = setUp({
      row: { pendingOtherAssetsChangeIndex: '8', checkoutSwapPolicySeed: 4n },
      proposals: { '8': proposal({ settled: true, status: 'Rejected' }) },
    });
    await expect(service.availability(USER)).resolves.toEqual({ state: 'off' });
    expect(state.account).toMatchObject({
      pendingOtherAssetsChangeIndex: null,
      checkoutSwapPolicySeed: null,
    });
    expect(recorded).toEqual(['rejected']);
  });

  it('still sees a waiting change through after the feature is switched off', async () => {
    const { service } = setUp({
      enabled: false,
      row: { pendingOtherAssetsChangeIndex: '8', checkoutSwapPolicySeed: 3n },
      proposals: {
        '8': proposal({
          statusTimestamp: BigInt(Math.floor(Date.now() / 1000) - DAY - 5),
        }),
      },
    });
    await expect(service.availability(USER)).resolves.toMatchObject({
      state: 'pending',
    });
    await expect(service.next(USER)).resolves.toMatchObject({
      step: 'execute',
    });
  });
});
