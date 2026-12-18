import type { ConfigService } from '@nestjs/config';
import { getBase58Decoder } from '@solana/kit';
import {
  Keypair,
  PublicKey,
  type TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import {
  deriveAccountAddresses,
  derivePolicyAddress,
  describeTransaction,
} from '@prydd/smart-account';

import type { AccountEventsService } from '../activity/account-events.service';
import type { DbService } from '../db/db.service';
import type { RecoveryChallengeService } from '../recovery/recovery-challenge.service';
import type { RecoveryService } from '../recovery/recovery.service';
import { RecoveryReleaseFrozenError } from '../recovery/recovery.errors';
import { InMemoryPreparedTxStore } from '../prepared/prepared-tx.memory';
import type { WalletProvider } from '../wallet/wallet-provider.interface';
import { PasskeyInUseError } from './account.errors';
import {
  ABOVE_LIMIT_POLICY_SEED,
  CHECKOUT_SWAP_POLICY_SEED,
  SPENDING_LIMIT_POLICY_SEED,
  type ProposalState,
  type ProvisioningChain,
  type SquadsAccountRow,
  type SquadsAccountStore,
} from './account.interface';
import { OtherAssetsService } from './other-assets.service';
import { PrimaryRotationService } from './primary-rotation.service';
import { SpendingLimitChangeService } from './spending-limit-change.service';
import { SwapAccessService } from './swap-access.service';

/**
 * The lost-passkey flow. What matters here is what may be staged at all: the
 * incoming signer comes off a verified identity token, a credential bound to
 * another account is refused, and the binding only moves when the chain says
 * the change executed.
 */

const USER = 'user-1';
const OLD_PRIMARY = Keypair.generate().publicKey.toBase58();
const NEW_PRIMARY = Keypair.generate().publicKey.toBase58();
const APPROVAL = Keypair.generate().publicKey.toBase58();
const NEW_DID = 'did:privy:new';
const RECOVERY = Keypair.generate().publicKey.toBase58();

const secret = () => getBase58Decoder().decode(Keypair.generate().secretKey);
const CONFIG: Record<string, string> = {
  CHECKOUT_GUARD_SECRET_KEY: secret(),
  CHECKOUT_SETTLEMENT_OWNER_SECRET_KEY: secret(),
  EXPO_PUBLIC_USDC_MINT_ADDRESS: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
};
const config = {
  get: (key: string) => CONFIG[key],
  getOrThrow: (key: string) => CONFIG[key],
} as unknown as ConfigService;

function account(patch: Partial<SquadsAccountRow> = {}): SquadsAccountRow {
  return {
    userId: USER,
    settingsSeed: 42n,
    settingsAddress: Keypair.generate().publicKey.toBase58(),
    vaultAddress: Keypair.generate().publicKey.toBase58(),
    primarySigner: OLD_PRIMARY,
    approvalSigner: APPROVAL,
    approvalSubOrgId: 'suborg-1',
    ...patch,
  };
}

function fakeStore(row: SquadsAccountRow) {
  let current = row;
  const patches: Partial<SquadsAccountRow>[] = [];
  const store = {
    findByUserId: () => Promise.resolve(current),
    withUserLock: <T>(_userId: string, fn: () => Promise<T>) => fn(),
    updateByUserId: (
      _userId: string,
      patch: Partial<SquadsAccountRow>,
    ): Promise<SquadsAccountRow> => {
      patches.push(patch);
      current = { ...current, ...patch };
      return Promise.resolve(current);
    },
  } as unknown as SquadsAccountStore;
  return { store, patches, read: () => current };
}

function fakeDb(boundElsewhere: boolean) {
  const rebinds: Record<string, unknown>[] = [];
  const db = {
    client: {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () =>
              Promise.resolve(
                boundElsewhere ? [{ userId: 'somebody-else' }] : [],
              ),
          }),
        }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: () => {
            rebinds.push(values);
            return Promise.resolve();
          },
        }),
      }),
    },
  } as unknown as DbService;
  return { db, rebinds };
}

function fakeEvents() {
  const recorded: string[] = [];
  const events = {
    recordSettingsChangeStaged: () => {
      recorded.push('staged');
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
    recordSpendingLimitChanged: () => {
      recorded.push('limit_changed');
      return Promise.resolve(null);
    },
    recordPasskeyEnrolled: () => {
      recorded.push('passkey_enrolled');
      return Promise.resolve(null);
    },
  } as unknown as AccountEventsService;
  return { events, recorded };
}

function policyAt(row: SquadsAccountRow, seed: bigint): PublicKey {
  return derivePolicyAddress(
    deriveAccountAddresses(row.settingsSeed).settings,
    seed,
  );
}

function setUp(opts: {
  row?: SquadsAccountRow;
  frozen?: boolean;
  boundElsewhere?: boolean;
  proposalStatus?: 'Executed' | 'Rejected';
  /** The Settings signer set as the chain reports it. */
  signers?: string[];
  /** The Settings index as the chain reports it. */
  transactionIndex?: bigint;
  /** Whether the Account carries the checkout-swap policy. */
  checkoutSwap?: boolean;
  /** Where that policy sits, when it was added after signup. */
  checkoutSeed?: bigint;
  /** Proposals by index, where a test needs more than one. */
  proposals?: Record<string, ProposalState>;
  /** The seed the Spending Limit sits at, or null once it was removed. */
  limitSeed?: bigint | null;
  /** A change every signer has approved and whose time lock has run. */
  readyToExecute?: boolean;
  /** Runs when anything is sent, where a test needs the chain to move. */
  onSubmit?: () => void;
}) {
  const row = opts.row ?? account();
  const { store, patches, read } = fakeStore(row);
  const { db, rebinds } = fakeDb(opts.boundElsewhere ?? false);
  const { events, recorded } = fakeEvents();
  const limitSeed =
    opts.limitSeed === undefined ? SPENDING_LIMIT_POLICY_SEED : opts.limitSeed;
  const compiled: TransactionInstruction[][] = [];

  const chain = {
    rentPayer: Keypair.generate().publicKey.toBase58(),
    readSettings: () =>
      Promise.resolve({
        timeLockSeconds: 86_400,
        transactionIndex: opts.transactionIndex ?? 7n,
        policySeed: null,
        signers: (opts.signers ?? [OLD_PRIMARY, APPROVAL]).map((key) => ({
          key: new PublicKey(key),
          permissions: { mask: 7 },
        })),
      }),
    policyExists: (_settings: string, seed: bigint) =>
      Promise.resolve(
        seed === limitSeed ||
          seed === ABOVE_LIMIT_POLICY_SEED ||
          (seed === (opts.checkoutSeed ?? CHECKOUT_SWAP_POLICY_SEED) &&
            (opts.checkoutSwap ?? false)),
      ),
    readSpendingLimit: (_settings: string, seed: bigint) => {
      if (seed !== limitSeed) {
        return Promise.reject(new Error(`No policy account at seed ${seed}`));
      }
      return Promise.resolve({
        policy: policyAt(row, seed),
        mint: new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'),
        maxPerUse: 100_000_000n,
        maxPerPeriod: 500_000_000n,
        remainingInPeriod: 500_000_000n,
        period: 'Daily',
        destinations: [],
      });
    },
    readProposal: (_settings: string, index: bigint) =>
      Promise.resolve(
        opts.proposals
          ? (opts.proposals[index.toString()] ?? null)
          : opts.readyToExecute
            ? {
                settled: false,
                status: 'Approved',
                approved: [APPROVAL, RECOVERY],
                statusTimestamp: 0n,
              }
            : opts.proposalStatus
              ? {
                  settled: true,
                  status: opts.proposalStatus,
                  approved: [],
                  statusTimestamp: 0n,
                }
              : null,
      ),
    compile: ({ instructions }: { instructions: TransactionInstruction[] }) => {
      compiled.push(instructions);
      return Promise.resolve({
        unsignedTxBase64: transactionOf(instructions),
        messageBase64: 'msg',
        blockhash: 'hash',
        lastValidBlockHeight: 1,
      });
    },
    submit: () => {
      opts.onSubmit?.();
      return Promise.resolve('sig');
    },
  } as unknown as ProvisioningChain;
  const prepared = new InMemoryPreparedTxStore();
  const consumed: string[] = [];
  const policyChanges = [
    store,
    chain,
    {
      pendingChange: () => Promise.resolve(null),
    } as unknown as RecoveryService,
    events,
  ] as const;

  const service = new PrimaryRotationService(
    store,
    chain,
    {
      verifyIdToken: () =>
        Promise.resolve({
          providerUserId: NEW_DID,
          email: null,
          walletAddress: NEW_PRIMARY,
          passkeys: [],
        }),
    } as unknown as WalletProvider,
    {
      assertReleaseAllowed: () =>
        opts.frozen
          ? Promise.reject(new RecoveryReleaseFrozenError('release is frozen'))
          : Promise.resolve(),
      list: () =>
        Promise.resolve([
          { channel: 'email', status: 'active', address: RECOVERY },
        ]),
      signerAnchoredOn: () =>
        Promise.resolve({ id: 'recovery-1', address: RECOVERY }),
      approveWithRecoverySigner: (_userId: string, tx: VersionedTransaction) =>
        Promise.resolve(tx),
    } as unknown as RecoveryService,
    {
      assertGrant: () => Promise.resolve({ target: 'consumer@example.com' }),
      consume: (grantId: string) => {
        consumed.push(grantId);
        return Promise.resolve();
      },
    } as unknown as RecoveryChallengeService,
    events,
    db,
    config,
    { registerWebhookAddress: () => Promise.resolve() } as never,
    prepared,
    new SpendingLimitChangeService(...policyChanges, config, prepared),
    new SwapAccessService(...policyChanges, prepared),
    new OtherAssetsService(...policyChanges, prepared, config),
  );

  return {
    service,
    patches,
    read,
    rebinds,
    recorded,
    compiled,
    consumed,
    prepared,
  };
}

function transactionOf(instructions: TransactionInstruction[]): string {
  const message = new TransactionMessage({
    payerKey: new PublicKey(APPROVAL),
    recentBlockhash: PublicKey.default.toBase58(),
    instructions,
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(message).serialize()).toString(
    'base64',
  );
}

describe('PrimaryRotationService.start', () => {
  it('refuses to stage anything while recovery release is frozen', async () => {
    const { service, patches } = setUp({ frozen: true });
    await expect(
      service.start(USER, 'grant-1', 'token'),
    ).rejects.toBeInstanceOf(RecoveryReleaseFrozenError);
    expect(patches).toHaveLength(0);
  });

  it('refuses a passkey already bound to another account', async () => {
    const { service, patches } = setUp({ boundElsewhere: true });
    await expect(
      service.start(USER, 'grant-1', 'token'),
    ).rejects.toBeInstanceOf(PasskeyInUseError);
    expect(patches).toHaveLength(0);
  });

  it('is a no-op when the verified passkey is already the primary signer', async () => {
    const { service, patches } = setUp({
      row: account({ primarySigner: NEW_PRIMARY }),
    });
    const plan = await service.start(USER, 'grant-1', 'token');
    expect(plan).toEqual({ done: true });
    expect(patches).toHaveLength(0);
  });

  it('stages the swap, records it, and prepares the propose step', async () => {
    const { service, read, recorded } = setUp({});
    const plan = await service.start(USER, 'grant-1', 'token');
    expect(plan.step).toBe('propose');
    expect(plan.needsApprovalSignature).toBe(true);
    expect(read().pendingPrimarySigner).toBe(NEW_PRIMARY);
    expect(read().pendingPrimaryProviderId).toBe(NEW_DID);
    expect(read().pendingPrimaryChangeIndex).toBe('8');
    expect(recorded).toContain('staged');
  });

  it('refuses a second replacement while one is already in flight', async () => {
    const { service, read } = setUp({
      row: account({
        pendingPrimarySigner: Keypair.generate().publicKey.toBase58(),
        pendingPrimaryProviderId: 'did:privy:earlier',
        pendingPrimaryChangeIndex: '8',
      }),
    });
    await expect(service.start(USER, 'grant-1', 'token')).rejects.toThrow(
      'already in flight',
    );
    expect(read().pendingPrimaryProviderId).toBe('did:privy:earlier');
  });

  it('refuses to race a device rotation already in flight', async () => {
    const { service } = setUp({
      row: account({ pendingApprovalChangeIndex: '5' }),
    });
    await expect(service.start(USER, 'grant-1', 'token')).rejects.toThrow(
      'already in flight',
    );
  });
});

describe('PrimaryRotationService settle', () => {
  const staged = () =>
    account({
      pendingPrimarySigner: NEW_PRIMARY,
      pendingPrimaryProviderId: NEW_DID,
      pendingPrimaryChangeIndex: '8',
    });

  it('moves the signer and the credential binding only on Executed', async () => {
    const { service, read, rebinds, recorded } = setUp({
      row: staged(),
      proposalStatus: 'Executed',
      signers: [NEW_PRIMARY, APPROVAL],
    });
    const plan = await service.next(USER);
    expect(plan).toEqual({ done: true });

    expect(read().primarySigner).toBe(NEW_PRIMARY);
    expect(read().pendingPrimarySigner).toBeNull();
    expect(rebinds).toHaveLength(1);
    expect(rebinds[0]).toMatchObject({
      providerUserId: NEW_DID,
      walletAddress: NEW_PRIMARY,
    });
    expect(recorded).toContain('executed');
    expect(recorded).toContain('passkey_enrolled');
  });

  it('forgets the swap and rebinds nothing when the change was rejected', async () => {
    const { service, read, rebinds, recorded } = setUp({
      row: staged(),
      proposalStatus: 'Rejected',
    });
    const plan = await service.next(USER);
    expect(plan).toEqual({ done: true });

    expect(read().primarySigner).toBe(OLD_PRIMARY);
    expect(read().pendingPrimarySigner).toBeNull();
    expect(rebinds).toHaveLength(0);
    expect(recorded).toContain('rejected');
    expect(recorded).not.toContain('passkey_enrolled');
  });
});

describe('PrimaryRotationService against a signer set that disagrees', () => {
  const staged = () =>
    account({
      pendingPrimarySigner: NEW_PRIMARY,
      pendingPrimaryProviderId: NEW_DID,
      pendingPrimaryChangeIndex: '8',
    });

  it('refuses to rebind the credential when the executed index did not install it', async () => {
    const { service, read, rebinds, recorded } = setUp({
      row: staged(),
      proposalStatus: 'Executed',
      signers: [OLD_PRIMARY, APPROVAL],
    });

    // Rebinding here would open this Account to a passkey the signer set
    // never accepted.
    await expect(service.next(USER)).rejects.toThrow(
      'did not install the staged primary signer',
    );
    expect(read().primarySigner).toBe(OLD_PRIMARY);
    expect(read().pendingPrimarySigner).toBe(NEW_PRIMARY);
    expect(rebinds).toHaveLength(0);
    expect(recorded).not.toContain('passkey_enrolled');
  });

  it('clears a staged index the chain has moved past without a proposal', async () => {
    const { service, read, rebinds, recorded } = setUp({
      row: account({
        pendingPrimarySigner: NEW_PRIMARY,
        pendingPrimaryProviderId: NEW_DID,
        pendingPrimaryChangeIndex: '5',
      }),
    });

    const plan = await service.next(USER);

    expect(plan).toEqual({ done: true });
    expect(read().pendingPrimarySigner).toBeNull();
    expect(read().pendingPrimaryChangeIndex).toBeNull();
    expect(read().primarySigner).toBe(OLD_PRIMARY);
    expect(rebinds).toHaveLength(0);
    expect(recorded).toContain('rejected');
  });

  it('lets a fresh passkey be staged once the stale index is cleared', async () => {
    const { service, read } = setUp({
      row: account({
        pendingPrimarySigner: Keypair.generate().publicKey.toBase58(),
        pendingPrimaryProviderId: 'did:privy:earlier',
        pendingPrimaryChangeIndex: '5',
      }),
    });

    const plan = await service.start(USER, 'grant-1', 'token');

    expect(plan.step).toBe('propose');
    expect(read().pendingPrimarySigner).toBe(NEW_PRIMARY);
    expect(read().pendingPrimaryChangeIndex).toBe('8');
  });
});

describe('PrimaryRotationService with the checkout-swap policy', () => {
  const proposal = (patch: Partial<ProposalState> = {}): ProposalState => ({
    approved: [APPROVAL, RECOVERY],
    rejected: [],
    cancelled: [],
    settled: false,
    status: 'Approved',
    statusTimestamp: 0n,
    ...patch,
  });
  const paired = (patch: Partial<SquadsAccountRow> = {}) =>
    account({
      pendingPrimarySigner: NEW_PRIMARY,
      pendingPrimaryProviderId: NEW_DID,
      pendingPrimaryCheckoutChangeIndex: '8',
      pendingPrimaryChangeIndex: '9',
      ...patch,
    });

  it('stages the move one index below the swap, voting as it proposes', async () => {
    const { service, read, compiled } = setUp({ checkoutSwap: true });
    const plan = await service.start(USER, 'grant-1', 'token');

    expect(plan.step).toBe('propose-checkout');
    expect(plan.checkoutChangeIndex).toBe('8');
    expect(plan.changeIndex).toBe('9');
    expect(read().pendingPrimaryCheckoutChangeIndex).toBe('8');
    expect(read().pendingPrimaryChangeIndex).toBe('9');
    // Write, proposal, and the Device Key's approval.
    expect(compiled.at(-1)).toHaveLength(3);
  });

  it('stages the swap once the move is proposed', async () => {
    const { service } = setUp({
      row: paired(),
      checkoutSwap: true,
      transactionIndex: 8n,
      proposals: { '8': proposal({ status: 'Active', approved: [APPROVAL] }) },
    });
    const plan = await service.next(USER);
    expect(plan.step).toBe('propose');
    expect(plan.checkoutChangeIndex).toBeUndefined();
  });

  it('refuses to stage the swap when the index below was taken by something else', async () => {
    const { service, read } = setUp({
      row: paired(),
      checkoutSwap: true,
      transactionIndex: 8n,
      proposals: {},
    });
    const plan = await service.next(USER);
    expect(plan).toEqual({ done: true });
    expect(read().pendingPrimaryChangeIndex).toBeNull();
    expect(read().pendingPrimaryCheckoutChangeIndex).toBeNull();
  });

  it('executes the move just before the swap, in one transaction', async () => {
    const { service, compiled } = setUp({
      row: paired(),
      checkoutSwap: true,
      proposals: { '8': proposal(), '9': proposal() },
    });
    const plan = await service.next(USER);
    expect(plan.step).toBe('execute');
    expect(plan.checkoutChangeIndex).toBe('8');
    expect(compiled.at(-1)).toHaveLength(2);
  });

  it('moves a policy that was added after signup from where it sits', async () => {
    const row = paired({ checkoutSwapPolicySeed: 5n });
    const { service, compiled } = setUp({
      row,
      checkoutSwap: true,
      checkoutSeed: 5n,
      proposals: { '8': proposal(), '9': proposal() },
    });
    await service.next(USER);
    const [move] = compiled.at(-1)!;
    expect(move.keys.map((key) => key.pubkey.toBase58())).toContain(
      policyAt(row, 5n).toBase58(),
    );
  });

  it('lands the swap alone when the move was rejected', async () => {
    const { service, compiled } = setUp({
      row: paired(),
      checkoutSwap: true,
      proposals: {
        '8': proposal({ settled: true, status: 'Rejected' }),
        '9': proposal(),
      },
    });
    const plan = await service.next(USER);
    expect(plan.step).toBe('execute');
    expect(plan.checkoutChangeIndex).toBeUndefined();
    expect(compiled.at(-1)).toHaveLength(1);
  });
});

describe('PrimaryRotationService across Spending Limit states', () => {
  const ready = (patch: Partial<SquadsAccountRow> = {}) =>
    account({
      pendingPrimarySigner: NEW_PRIMARY,
      pendingPrimaryProviderId: NEW_DID,
      pendingPrimaryChangeIndex: '7',
      ...patch,
    });

  /** The policies a step names, in the order the program consumes them. */
  function policiesIn(
    row: SquadsAccountRow,
    instructions: TransactionInstruction[],
  ): bigint[] {
    const keys = instructions.flatMap((ix) =>
      ix.keys.map((key) => key.pubkey.toBase58()),
    );
    return [1n, 2n, 3n]
      .map((seed) => ({
        seed,
        at: keys.indexOf(policyAt(row, seed).toBase58()),
      }))
      .filter(({ at }) => at !== -1)
      .sort((a, b) => a.at - b.at)
      .map(({ seed }) => seed);
  }

  it('stages a replacement once the Spending Limit was removed', async () => {
    const { service, read } = setUp({ limitSeed: null });

    const plan = await service.start(USER, 'grant-1', 'token');

    expect(plan.step).toBe('propose');
    expect(read().pendingPrimarySigner).toBe(NEW_PRIMARY);
  });

  it('stages a replacement for a limit set again at a later seed', async () => {
    const { service } = setUp({
      row: account({ spendingLimitPolicySeed: 3n }),
      limitSeed: 3n,
    });

    const plan = await service.start(USER, 'grant-1', 'token');

    expect(plan.step).toBe('propose');
    // The policy at that seed is the limit, not permission to pay from tokens.
    expect(plan.checkoutChangeIndex).toBeUndefined();
  });

  it.each([
    { name: 'the original limit', seed: 1n, policies: [1n, 2n] },
    { name: 'no limit', seed: null, policies: [2n] },
    { name: 'a limit at a later seed', seed: 3n, policies: [3n, 2n] },
  ])('executes against the policies of $name', async ({ seed, policies }) => {
    const row = ready(seed === 3n ? { spendingLimitPolicySeed: 3n } : {});
    const { service, compiled } = setUp({
      row,
      limitSeed: seed,
      readyToExecute: true,
    });

    const plan = await service.next(USER);

    expect(plan.step).toBe('execute');
    expect(policiesIn(row, compiled[0])).toEqual(policies);
  });
});

/**
 * Only the passkey can land a waiting policy change, and rejecting one takes
 * it too. Neither is possible once it is lost, so the two keys recovery does
 * hold stop the change and the replacement goes ahead.
 */
describe('PrimaryRotationService beside a waiting policy change', () => {
  const waiting = (patch: Partial<ProposalState> = {}): ProposalState => ({
    approved: [OLD_PRIMARY, APPROVAL],
    rejected: [],
    cancelled: [],
    settled: false,
    status: 'Approved',
    statusTimestamp: 0n,
    ...patch,
  });
  const removal = {
    pendingSpendingLimitChangeIndex: '7',
    pendingSpendingLimitAmount: null,
    pendingSpendingLimitPolicySeed: 1n,
  };

  function votesIn(
    row: SquadsAccountRow,
    instructions: TransactionInstruction[],
  ) {
    const described = describeTransaction(transactionOf(instructions), {
      addresses: deriveAccountAddresses(row.settingsSeed),
    });
    if (described.kind === 'stop-changes') {
      return {
        signer: described.signer.toBase58(),
        count: described.proposals.length,
      };
    }
    // A single change is stopped by a plain vote on it, which the phone reads
    // as a stop too. Every change waiting here is already approved, so the
    // only vote that stops it is a cancel.
    const [only] = described.kind === 'vote' ? described.votes : [];
    if (
      described.kind !== 'vote' ||
      described.votes.length !== 1 ||
      only?.kind !== 'cancel'
    ) {
      throw new Error(described.kind);
    }
    return { signer: only.signer.toBase58(), count: 1 };
  }

  it.each([
    ['Spending Limit', removal],
    ['Swap', { pendingSwapAccessChangeIndex: '7' }],
    [
      'other assets',
      { pendingOtherAssetsChangeIndex: '7', checkoutSwapPolicySeed: 3n },
    ],
  ])(
    'stops a waiting %s change, then stages the swap',
    async (_kind, patch) => {
      const row = account(patch);
      const proposals = { '7': waiting() };
      const { service, read, compiled, consumed } = setUp({
        row,
        proposals,
        onSubmit: () => {
          proposals['7'] = waiting({
            settled: true,
            status: 'Cancelled',
            cancelled: [APPROVAL, RECOVERY],
          });
        },
      });

      const first = await service.start(USER, 'grant-1', 'token');
      expect(first.step).toBe('stop-waiting');
      expect(first.needsApprovalSignature).toBe(true);
      expect(votesIn(row, compiled.at(-1)!)).toEqual({
        signer: APPROVAL,
        count: 1,
      });

      proposals['7'] = waiting({ cancelled: [APPROVAL] });
      const second = await service.next(USER, 'grant-1');
      expect(votesIn(row, compiled.at(-2)!).signer).toBe(RECOVERY);
      expect(second.step).toBe('propose');
      // The same code still has to buy the approval of the swap itself.
      expect(consumed).toHaveLength(0);

      expect(read()).toMatchObject({
        pendingPrimarySigner: NEW_PRIMARY,
        pendingPrimaryChangeIndex: '8',
      });
      for (const key of Object.keys(patch)) {
        expect(read()[key as keyof SquadsAccountRow] ?? null).toBeNull();
      }
    },
  );

  it('stops several in one confirmation, rejecting the ones not approved', async () => {
    const row = account({
      ...removal,
      pendingSpendingLimitChangeIndex: '6',
      pendingSwapAccessChangeIndex: '7',
    });
    const { service, compiled } = setUp({
      row,
      proposals: {
        '6': waiting({ status: 'Active', approved: [OLD_PRIMARY] }),
        '7': waiting(),
      },
    });
    const plan = await service.start(USER, 'grant-1', 'token');
    expect(plan.step).toBe('stop-waiting');
    expect(votesIn(row, compiled.at(-1)!).count).toBe(2);
  });

  it('asks for the code again rather than voting without one', async () => {
    const { service } = setUp({
      row: account({
        ...removal,
        pendingPrimarySigner: NEW_PRIMARY,
        pendingPrimaryProviderId: NEW_DID,
        pendingPrimaryChangeIndex: '8',
      }),
      proposals: { '7': waiting({ cancelled: [APPROVAL] }) },
    });
    await expect(service.next(USER)).rejects.toThrow(
      'needs a verified recovery session',
    );
  });

  it('goes straight to the swap when the change was never proposed', async () => {
    const { service, read } = setUp({
      row: account({ ...removal, pendingSpendingLimitChangeIndex: '8' }),
      proposals: {},
    });
    const plan = await service.start(USER, 'grant-1', 'token');
    expect(plan.step).toBe('propose');
    expect(read().pendingSpendingLimitChangeIndex).toBeNull();
    expect(read().pendingPrimaryChangeIndex).toBe('8');
  });

  it.each([
    [
      'Spending Limit',
      `spending-limit-change:${USER}`,
      { ...removal, pendingSpendingLimitChangeIndex: '8' },
    ],
    ['Swap', `swap_access:${USER}`, { pendingSwapAccessChangeIndex: '8' }],
  ])(
    'holds off while a %s change may still be on its way to the chain',
    async (_kind, key, patch) => {
      const { service, read, prepared } = setUp({
        row: account(patch),
        proposals: {},
      });
      await prepared.set(key, 'message', 60);

      await expect(service.start(USER, 'grant-1', 'token')).rejects.toThrow(
        'may still be going through',
      );
      expect(read().pendingPrimarySigner ?? null).toBeNull();

      await prepared.delete(key);
      expect((await service.start(USER, 'grant-1', 'token')).step).toBe(
        'propose',
      );
    },
  );

  it('records a change that landed unnoticed and swaps from what it left', async () => {
    const { service, read, recorded } = setUp({
      row: account(removal),
      proposals: { '7': waiting({ settled: true, status: 'Executed' }) },
      limitSeed: null,
    });
    const plan = await service.start(USER, 'grant-1', 'token');
    expect(plan.step).toBe('propose');
    expect(recorded).toContain('limit_changed');
    expect(read().pendingSpendingLimitChangeIndex).toBeNull();
  });

  it('moves the checkout policy too when it landed before it could be stopped', async () => {
    const proposals = { '7': waiting() };
    const { service, read } = setUp({
      row: account({
        pendingOtherAssetsChangeIndex: '7',
        checkoutSwapPolicySeed: 3n,
        pendingPrimarySigner: NEW_PRIMARY,
        pendingPrimaryProviderId: NEW_DID,
        pendingPrimaryChangeIndex: '8',
      }),
      proposals,
      checkoutSwap: true,
    });
    proposals['7'] = waiting({ settled: true, status: 'Executed' });
    const plan = await service.next(USER, 'grant-1');
    expect(plan.step).toBe('propose-checkout');
    expect(read()).toMatchObject({
      pendingPrimaryCheckoutChangeIndex: '8',
      pendingPrimaryChangeIndex: '9',
      checkoutSwapPolicySeed: 3n,
    });
  });
});
