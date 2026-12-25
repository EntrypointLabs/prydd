/*
 * Groups against the real Squads bytecode in LiteSVM: one shared Account whose
 * members each spend alone up to their own limit, and where any two approve
 * the rest. No Prydd key sits anywhere on a group.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  ComputeBudgetProgram,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  type AccountInfo,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  accounts,
  getProposalPda,
  getTransactionPda,
  instructions,
  types,
} from "@sqds/smart-account";
import { describe, expect, it, vi } from "vitest";

import { LiteSVM } from "./litesvm.js";
import {
  associatedTokenAddress,
  buildApproveGroupPayment,
  buildCloseGroupPayment,
  buildConfirmLeave,
  buildCreateGroup,
  buildDeclineGroupPayment,
  buildFinishLeave,
  buildLeaveGroup,
  buildProposeGroupPayment,
  buildProvisionGroup,
  buildSpend,
  checkGroupAccounts,
  checkGroupMessage,
  decodeProposal,
  groupLeaveActions,
  groupPolicySeeds,
  deriveGroupPaymentAddress,
  groupCashAddress,
  groupPaymentMessage,
  groupPaymentSteps,
  readGroupPaymentMessage,
  type AccountAddresses,
  type GroupAccounts,
  type GroupAccountTerms,
  type GroupCheck,
  type GroupPolicies,
} from "../src/index.js";
import { transferChecked } from "../src/spend.js";

const FIXTURES = join(import.meta.dirname, "fixtures");
const PROGRAM_SO = join(FIXTURES, "program.so");
const PROGRAM_CONFIG = join(FIXTURES, "program-config.json");
const HAVE_FIXTURES = existsSync(PROGRAM_SO) && existsSync(PROGRAM_CONFIG);
const PROGRAM_ADDRESS = new PublicKey(
  "SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG",
);
const TOKEN_PROGRAM = new PublicKey(
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
);
const TIME_LOCK = 60;
const DAILY = 50_000_000n;

const failed = (result: unknown): boolean =>
  typeof (result as { err?: unknown })?.err === "function";

interface Group {
  svm: LiteSVM;
  addresses: AccountAddresses;
  policies: GroupPolicies;
  members: Keypair[];
  payer: Keypair;
  mint: PublicKey;
  cash: PublicKey;
  outsider: PublicKey;
  outsiderCash: PublicKey;
  provisionSize: number;
}

function send(
  svm: LiteSVM,
  payer: Keypair,
  ixs: TransactionInstruction[],
  signers: Keypair[],
) {
  const message = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: svm.latestBlockhash(),
    instructions: ixs,
  }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  tx.sign([
    payer,
    ...signers.filter((s) => !s.publicKey.equals(payer.publicKey)),
  ]);
  const result = svm.sendTransaction(tx);
  svm.expireBlockhash();
  return { result, size: tx.serialize().length };
}

function ok(
  svm: LiteSVM,
  payer: Keypair,
  ixs: TransactionInstruction[],
  signers: Keypair[],
) {
  const { result, size } = send(svm, payer, ixs, signers);
  if (failed(result)) throw new Error(String(result));
  expect(size).toBeLessThanOrEqual(1232);
  return size;
}

function writeAccount(
  svm: LiteSVM,
  address: PublicKey,
  owner: PublicKey,
  data: Buffer,
) {
  svm.setAccount(address, {
    lamports: Number(svm.minimumBalanceForRentExemption(BigInt(data.length))),
    data,
    owner,
    executable: false,
    rentEpoch: 0,
  });
}

function writeTokenAccount(
  svm: LiteSVM,
  address: PublicKey,
  mint: PublicKey,
  owner: PublicKey,
  amount: bigint,
) {
  const data = Buffer.alloc(165);
  mint.toBuffer().copy(data, 0);
  owner.toBuffer().copy(data, 32);
  data.writeBigUInt64LE(amount, 64);
  data.writeUInt8(1, 108);
  writeAccount(svm, address, TOKEN_PROGRAM, data);
}

function tokenBalance(svm: LiteSVM, address: PublicKey): bigint {
  return Buffer.from(svm.getAccount(address)!.data).readBigUInt64LE(64);
}

function decode<T>(svm: LiteSVM, address: PublicKey, from: unknown): T {
  const account = svm.getAccount(address)!;
  return (
    from as { fromAccountInfo: (i: unknown) => [T, number] }
  ).fromAccountInfo({
    ...account,
    data: Buffer.from(account.data),
  })[0];
}

interface Tamper {
  /** Run by the creator, alone, before provisioning starts. */
  before?: (g: {
    addresses: AccountAddresses;
    members: Keypair[];
    payer: Keypair;
  }) => TransactionInstruction[];
  /** Sent in place of the first provisioning step. */
  firstStep?: (g: {
    addresses: AccountAddresses;
    members: Keypair[];
    payer: Keypair;
    mint: PublicKey;
  }) => TransactionInstruction;
  /** Stops before the step that adds the other members. */
  withoutClosing?: boolean;
}

function group(memberCount: number, tamper: Tamper = {}): Group {
  const svm = new LiteSVM().withLegacyRent();
  svm.addProgramFromFile(PROGRAM_ADDRESS, PROGRAM_SO);
  const raw = JSON.parse(readFileSync(PROGRAM_CONFIG, "utf8"));
  const configAddress = new PublicKey(raw.address);
  svm.setAccount(configAddress, {
    lamports: Number(raw.lamports),
    data: Buffer.from(raw.data, "base64"),
    owner: new PublicKey(raw.owner),
    executable: false,
    rentEpoch: 0,
  });
  const config = decode<{
    treasury: PublicKey;
    smartAccountIndex: { toString(): string };
  }>(svm, configAddress, accounts.ProgramConfig);
  svm.airdrop(config.treasury, BigInt(LAMPORTS_PER_SOL));
  const payer = Keypair.generate();
  svm.airdrop(payer.publicKey, BigInt(10 * LAMPORTS_PER_SOL));
  const members = Array.from({ length: memberCount }, () => Keypair.generate());

  const { instruction, addresses } = buildCreateGroup({
    creator: members[0]!.publicKey,
    feePayer: payer.publicKey,
    treasury: config.treasury,
    settingsSeed: BigInt(config.smartAccountIndex.toString()) + 1n,
  });
  const mint = Keypair.generate().publicKey;
  const mintData = Buffer.alloc(82);
  mintData.writeUInt8(6, 44);
  mintData.writeUInt8(1, 45);
  writeAccount(svm, mint, TOKEN_PROGRAM, mintData);
  const { steps, policies } = buildProvisionGroup({
    addresses,
    members: members.map((m) => ({
      signer: m.publicKey,
      maxPerPeriod: DAILY,
      period: "Daily",
    })),
    mint,
    feePayer: payer.publicKey,
    timeLockSeconds: TIME_LOCK,
  });
  ok(svm, payer, [instruction], []);
  for (const ix of tamper.before?.({ addresses, members, payer }) ?? [])
    ok(svm, payer, [ix], [members[0]!]);
  const run = tamper.withoutClosing ? steps.slice(0, -1) : steps;
  const provisionSize = Math.max(
    ...run.map((step, i) =>
      ok(
        svm,
        payer,
        [
          i === 0 && tamper.firstStep
            ? tamper.firstStep({ addresses, members, payer, mint })
            : step,
        ],
        [members[0]!],
      ),
    ),
  );

  const cash = associatedTokenAddress(addresses.vault, mint, TOKEN_PROGRAM);
  writeTokenAccount(svm, cash, mint, addresses.vault, 1_000_000_000n);
  const outsider = Keypair.generate().publicKey;
  const outsiderCash = associatedTokenAddress(outsider, mint, TOKEN_PROGRAM);
  writeTokenAccount(svm, outsiderCash, mint, outsider, 0n);
  return {
    svm,
    addresses,
    policies,
    members,
    payer,
    mint,
    cash,
    outsider,
    outsiderCash,
    provisionSize,
  };
}

function memberSpend(g: Group, i: number, amount: bigint) {
  return buildSpend({
    addresses: g.addresses,
    request: { mint: g.mint, amount, destination: g.outsider },
    route: { kind: "spending-limit", policy: g.policies.limits[i]! },
    signers: [g.members[i]!.publicKey],
    decimals: 6,
    tokenProgram: TOKEN_PROGRAM,
  });
}

function transfer(g: Group, amount: bigint) {
  return transferChecked({
    source: g.cash,
    mint: g.mint,
    destination: g.outsiderCash,
    authority: g.addresses.vault,
    amount,
    decimals: 6,
    tokenProgram: TOKEN_PROGRAM,
  });
}

function nextPaymentIndex(g: Group): bigint {
  const policy = decode<{ transactionIndex: { toString(): string } }>(
    g.svm,
    g.policies.shared,
    accounts.Policy,
  );
  return BigInt(policy.transactionIndex.toString()) + 1n;
}

describe.skipIf(!HAVE_FIXTURES)("Group Account", () => {
  it.each([2, 5])("provisions %i members", (count) => {
    const g = group(count);
    const settings = decode<{
      threshold: number;
      timeLock: number;
      signers: { key: PublicKey }[];
    }>(g.svm, g.addresses.settings, accounts.Settings);
    expect(settings.threshold).toBe(2);
    expect(settings.timeLock).toBe(TIME_LOCK);
    expect(settings.signers.map((s) => s.key.toBase58()).sort()).toEqual(
      g.members.map((m) => m.publicKey.toBase58()).sort(),
    );
    console.info(
      `provision for ${count} members: largest step ${g.provisionSize} bytes`,
    );
  });

  function groupAccounts(g: Group, extra: PublicKey[] = []): GroupAccounts {
    const read = (address: PublicKey) => {
      const account = g.svm.getAccount(address);
      return account
        ? ({
            ...account,
            data: Buffer.from(account.data),
          } as AccountInfo<Buffer>)
        : null;
    };
    const attached = [...g.policies.limits, g.policies.shared, ...extra];
    return {
      settings: read(g.addresses.settings),
      attached: attached.flatMap((address) => {
        const info = read(address);
        return info ? [{ address, info }] : [];
      }),
      cash: read(groupCashAddress(g.addresses.settings, g.mint)),
    };
  }

  const termsOf = (g: Group): GroupAccountTerms => ({
    settings: g.addresses.settings,
    signers: g.members.map((m) => m.publicKey),
    dailyLimit: DAILY,
    mint: g.mint,
    timeLockSeconds: TIME_LOCK,
  });

  it("accepts a group exactly as setup made it, before and after it is spent from", () => {
    const g = group(3);
    expect(checkGroupAccounts(groupAccounts(g), termsOf(g), true)).toBeNull();
    ok(g.svm, g.payer, [memberSpend(g, 0, 20_000_000n)], [g.members[0]!]);
    expect(checkGroupAccounts(groupAccounts(g), termsOf(g), true)).toBeNull();

    const early = group(3, { withoutClosing: true });
    expect(
      checkGroupAccounts(groupAccounts(early), termsOf(early), false),
    ).toBeNull();
    expect(
      checkGroupAccounts(groupAccounts(early), termsOf(early), true),
    ).not.toBeNull();
  });

  it("refuses a group whose creator wrote their own limit before setup ran", () => {
    const g = group(3, {
      firstStep: ({ addresses, members, payer, mint }) =>
        buildProvisionGroup({
          addresses,
          members: members.map((m, i) => ({
            signer: m.publicKey,
            maxPerPeriod: i === 0 ? 1_000_000_000_000n : DAILY,
            period: "Daily",
          })),
          mint,
          feePayer: payer.publicKey,
          timeLockSeconds: TIME_LOCK,
        }).steps[0]!,
    });
    expect(checkGroupAccounts(groupAccounts(g), termsOf(g), true)).toBe(
      `Policy ${g.policies.limits[0]!.toBase58()} is not the one setup creates`,
    );
  });

  it("refuses a group whose creator added a key of their own", () => {
    const extra = Keypair.generate().publicKey;
    const g = group(2, {
      before: ({ addresses, members, payer }) => [
        instructions.executeSettingsTransactionSync({
          settingsPda: addresses.settings,
          signers: [members[0]!.publicKey],
          actions: [
            {
              __kind: "AddSigner",
              newSigner: { key: extra, permissions: types.Permissions.all() },
            },
          ],
          feePayer: payer.publicKey,
        }),
      ],
    });
    expect(checkGroupAccounts(groupAccounts(g), termsOf(g), true)).toBe(
      "The group's signers are not its members",
    );
  });

  it("refuses a group holding anything setup did not create", () => {
    const g = group(2);
    expect(
      checkGroupAccounts(
        groupAccounts(g, [Keypair.generate().publicKey]),
        termsOf(g),
        true,
      ),
    ).toBeNull();
    const read = groupAccounts(g);
    read.attached.push({
      address: Keypair.generate().publicKey,
      info: read.attached[0]!.info,
    });
    expect(checkGroupAccounts(read, termsOf(g), true)).toBe(
      "The group holds accounts setup did not create",
    );
  });

  function nextSettingsIndex(g: Group): bigint {
    const settings = decode<{ transactionIndex: { toString(): string } }>(
      g.svm,
      g.addresses.settings,
      accounts.Settings,
    );
    return BigInt(settings.transactionIndex.toString()) + 1n;
  }

  function leave(g: Group, leaver: number) {
    const seeds = groupPolicySeeds(g.members.length);
    return {
      leaverSeed: seeds.limits[leaver]!,
      sharedSeed: seeds.shared,
      mint: g.mint,
    };
  }

  /** What the phone is handed to sign: a compute budget, then these. */
  function wire(g: Group, ixs: TransactionInstruction[]): string {
    const message = new TransactionMessage({
      payerKey: g.payer.publicKey,
      recentBlockhash: g.svm.latestBlockhash(),
      instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
        ...ixs,
      ],
    }).compileToV0Message();
    return Buffer.from(new VersionedTransaction(message).serialize()).toString(
      "base64",
    );
  }

  function staged(g: Group, index: bigint) {
    return accountInfo(
      g,
      getTransactionPda({
        settingsPda: g.addresses.settings,
        transactionIndex: index,
      })[0],
    );
  }

  function leaveCheck(
    g: Group,
    signer: number,
    leaver: number,
    index: bigint,
  ): Omit<Extract<GroupCheck, { kind: "leave" }>, "kind"> {
    return {
      feePayer: g.payer.publicKey,
      signer: g.members[signer]!.publicKey,
      settings: g.addresses.settings,
      personalVault: Keypair.generate().publicKey,
      seats: g.members.length,
      members: g.members.map((m, position) => ({
        signer: m.publicKey,
        position,
      })),
      leaver: g.members[leaver]!.publicKey,
      mint: g.mint,
      transactionIndex: index,
      settingsAccount: accountInfo(g, g.addresses.settings),
      policyAccounts: {
        leaver: accountInfo(g, g.policies.limits[leaver]!),
        shared: accountInfo(g, g.policies.shared),
      },
    };
  }

  function accountInfo(g: Group, address: PublicKey) {
    const account = g.svm.getAccount(address);
    return account
      ? ({ ...account, data: Buffer.from(account.data) } as AccountInfo<Buffer>)
      : null;
  }

  function waitOutTimeLock(g: Group) {
    const clock = g.svm.getClock();
    clock.unixTimestamp += BigInt(TIME_LOCK + 1);
    g.svm.setClock(clock);
    g.svm.expireBlockhash();
  }

  it("lets a member leave once another confirms and the time lock runs, keeping the money", () => {
    const g = group(3);
    const paymentIndex = nextPaymentIndex(g);
    const payment = [transfer(g, 300_000_000n)];
    ok(
      g.svm,
      g.payer,
      buildProposeGroupPayment({
        addresses: g.addresses,
        policy: g.policies.shared,
        transactionIndex: paymentIndex,
        proposer: g.members[0]!.publicKey,
        rentPayer: g.payer.publicKey,
        transfers: payment,
      }),
      [g.members[0]!],
    );

    const index = nextSettingsIndex(g);
    const { leaverSeed, sharedSeed, mint } = leave(g, 2);
    const sharedRules = () =>
      JSON.stringify(
        decode<{ policyState: unknown }>(
          g.svm,
          g.policies.shared,
          accounts.Policy,
        ).policyState,
      );
    const rules = sharedRules();
    const request = buildLeaveGroup({
      addresses: g.addresses,
      members: g.members.map((m) => m.publicKey),
      leaver: g.members[2]!.publicKey,
      leaverSeed,
      sharedSeed,
      mint,
      transactionIndex: index,
      rentPayer: g.payer.publicKey,
    });
    // The leaver's phone signs the request; nobody else's would.
    expect(
      checkGroupMessage(wire(g, request), {
        ...leaveCheck(g, 2, 2, index),
        kind: "leave",
      }),
    ).toBeNull();
    expect(
      checkGroupMessage(wire(g, request), {
        ...leaveCheck(g, 0, 0, index),
        kind: "leave",
      }),
    ).not.toBeNull();
    ok(g.svm, g.payer, request, [g.members[2]!]);
    const finish = (signer: Keypair) =>
      buildFinishLeave({
        addresses: g.addresses,
        transactionIndex: index,
        signer: signer.publicKey,
        leaverSeed,
        sharedSeed,
        rentCollector: g.payer.publicKey,
      });
    // The leaver's own approval is not enough.
    expect(
      failed(
        send(g.svm, g.payer, finish(g.members[1]!), [g.members[1]!]).result,
      ),
    ).toBe(true);
    const confirm = [
      buildConfirmLeave({
        addresses: g.addresses,
        transactionIndex: index,
        signer: g.members[0]!.publicKey,
      }),
    ];
    expect(
      checkGroupMessage(wire(g, confirm), {
        ...leaveCheck(g, 0, 2, index),
        kind: "confirm-leave",
        staged: staged(g, index),
      }),
    ).toBeNull();
    // Told someone else is leaving, the phone sees the change is not that.
    expect(
      checkGroupMessage(wire(g, confirm), {
        ...leaveCheck(g, 0, 1, index),
        kind: "confirm-leave",
        staged: staged(g, index),
      }),
    ).toBe("The change waiting is not this member leaving");
    ok(g.svm, g.payer, confirm, [g.members[0]!]);
    // Confirmed, but the time lock has not run.
    expect(
      failed(
        send(g.svm, g.payer, finish(g.members[1]!), [g.members[1]!]).result,
      ),
    ).toBe(true);
    // Still a member meanwhile, so still able to spend alone.
    ok(g.svm, g.payer, [memberSpend(g, 2, 1_000_000n)], [g.members[2]!]);

    waitOutTimeLock(g);
    expect(
      checkGroupMessage(wire(g, finish(g.members[1]!)), {
        ...leaveCheck(g, 1, 2, index),
        kind: "finish-leave",
        staged: staged(g, index),
      }),
    ).toBeNull();
    const before = g.svm.getBalance(g.payer.publicKey)!;
    ok(g.svm, g.payer, finish(g.members[1]!), [g.members[1]!]);
    expect(g.svm.getBalance(g.payer.publicKey)!).toBeGreaterThan(before);

    const settings = decode<{
      threshold: number;
      signers: { key: PublicKey }[];
    }>(g.svm, g.addresses.settings, accounts.Settings);
    const staying = [g.members[0]!, g.members[1]!].map((m) =>
      m.publicKey.toBase58(),
    );
    expect(settings.threshold).toBe(2);
    expect(settings.signers.map((s) => s.key.toBase58()).sort()).toEqual(
      [...staying].sort(),
    );
    expect(g.svm.getAccount(g.policies.limits[2]!)).toBeNull();
    const shared = decode<{
      threshold: number;
      signers: { key: PublicKey }[];
      transactionIndex: { toString(): string };
      staleTransactionIndex: { toString(): string };
    }>(g.svm, g.policies.shared, accounts.Policy);
    expect(shared.threshold).toBe(2);
    expect(shared.signers.map((s) => s.key.toBase58()).sort()).toEqual(
      [...staying].sort(),
    );
    // Payments waiting from before the change can no longer go through.
    expect(BigInt(shared.staleTransactionIndex.toString())).toBe(paymentIndex);

    // The money stayed, less the leaver's own spend.
    expect(tokenBalance(g.svm, g.cash)).toBe(999_000_000n);
    // The leaver can no longer spend, alone or as a vote.
    expect(
      failed(
        send(g.svm, g.payer, [memberSpend(g, 2, 1_000_000n)], [g.members[2]!])
          .result,
      ),
    ).toBe(true);
    expect(
      failed(
        send(
          g.svm,
          g.payer,
          buildApproveGroupPayment({
            addresses: g.addresses,
            policy: g.policies.shared,
            transactionIndex: paymentIndex,
            approver: g.members[1]!.publicKey,
            transfers: payment,
          }),
          [g.members[1]!],
        ).result,
      ),
    ).toBe(true);
    // Its accounts close, returning their rent.
    ok(
      g.svm,
      g.payer,
      [
        buildCloseGroupPayment({
          policy: g.policies.shared,
          transactionIndex: paymentIndex,
          rentCollector: g.payer.publicKey,
        }),
      ],
      [],
    );
    expect(
      g.svm.getAccount(
        deriveGroupPaymentAddress(g.policies.shared, paymentIndex),
      ),
    ).toBeNull();
    // The two who stayed still spend alone and together.
    ok(g.svm, g.payer, [memberSpend(g, 1, 10_000_000n)], [g.members[1]!]);
    const next = nextPaymentIndex(g);
    const after = [transfer(g, 200_000_000n)];
    ok(
      g.svm,
      g.payer,
      buildProposeGroupPayment({
        addresses: g.addresses,
        policy: g.policies.shared,
        transactionIndex: next,
        proposer: g.members[0]!.publicKey,
        rentPayer: g.payer.publicKey,
        transfers: after,
      }),
      [g.members[0]!],
    );
    ok(
      g.svm,
      g.payer,
      buildApproveGroupPayment({
        addresses: g.addresses,
        policy: g.policies.shared,
        transactionIndex: next,
        approver: g.members[1]!.publicKey,
        transfers: after,
      }),
      [g.members[1]!],
    );
    expect(sharedRules()).toBe(rules);
  });

  it("tells a payment that went out from one only closed", () => {
    const g = group(2);
    const transfers = [
      transferChecked({
        source: groupCashAddress(g.addresses.settings, g.mint),
        mint: g.mint,
        destination: g.outsiderCash,
        authority: g.addresses.vault,
        amount: 1n,
        decimals: 6,
        tokenProgram: TOKEN_PROGRAM,
      }),
    ];
    const payment = { policy: g.policies.shared, transactionIndex: 1n };
    const close = buildCloseGroupPayment({
      ...payment,
      rentCollector: g.payer.publicKey,
    });
    const approve = buildApproveGroupPayment({
      ...payment,
      addresses: g.addresses,
      approver: g.members[1]!.publicKey,
      transfers,
    });
    const decline = buildDeclineGroupPayment({
      ...payment,
      signer: g.members[1]!.publicKey,
    });
    const steps = (ixs: TransactionInstruction[], index = 1n) =>
      groupPaymentSteps(
        new TransactionMessage({
          payerKey: g.payer.publicKey,
          recentBlockhash: PublicKey.default.toBase58(),
          instructions: ixs,
        }).compileToV0Message(),
        undefined,
        getProposalPda({
          settingsPda: g.policies.shared,
          transactionIndex: index,
        })[0],
      );
    expect(steps([...approve, close])).toEqual({
      executed: true,
      closed: true,
    });
    expect(steps([decline, close])).toEqual({ executed: false, closed: true });
    expect(steps([decline])).toEqual({ executed: false, closed: false });
    // Another payment that only names this one's proposal says nothing of it.
    const unrelated = approve[1]!;
    const named = (ix: TransactionInstruction) =>
      new TransactionInstruction({
        programId: ix.programId,
        data: ix.data,
        keys: [
          ...ix.keys,
          {
            pubkey: getProposalPda({
              settingsPda: g.policies.shared,
              transactionIndex: 2n,
            })[0],
            isSigner: false,
            isWritable: false,
          },
        ],
      });
    expect(steps([named(unrelated), named(close)], 2n)).toEqual({
      executed: false,
      closed: false,
    });
    expect(steps([...approve, close], 2n)).toEqual({
      executed: false,
      closed: false,
    });
  });

  it("refuses a leave that would remove the limit of someone staying", () => {
    const g = group(3);
    const index = nextSettingsIndex(g);
    // The server swaps two seats, so the leaver's own limit would survive.
    const swapped = buildLeaveGroup({
      addresses: g.addresses,
      members: g.members.map((m) => m.publicKey),
      leaver: g.members[2]!.publicKey,
      ...leave(g, 1),
      transactionIndex: index,
      rentPayer: g.payer.publicKey,
    });
    const honest = leaveCheck(g, 2, 2, index);
    const lied = {
      ...honest,
      kind: "leave" as const,
      members: honest.members.map((m) => ({
        ...m,
        position: [0, 2, 1][m.position]!,
      })),
      policyAccounts: {
        ...honest.policyAccounts,
        leaver: accountInfo(g, g.policies.limits[1]!),
      },
    };
    expect(checkGroupMessage(wire(g, swapped), lied)).toBe(
      "These are not this member's approvals",
    );
    // Shown the leaver's real limit, it is not at the seat it was told.
    expect(
      checkGroupMessage(wire(g, swapped), {
        ...lied,
        policyAccounts: honest.policyAccounts,
      }),
    ).toBe("These are not this member's approvals");
    expect(
      checkGroupMessage(wire(g, swapped), {
        ...honest,
        kind: "leave",
        policyAccounts: { ...honest.policyAccounts, shared: null },
      }),
    ).toBe("These are not this member's approvals");
  });

  it("refuses to confirm a staged change that does more than one member leaving", () => {
    const g = group(3);
    const index = nextSettingsIndex(g);
    const stranger = Keypair.generate().publicKey;
    ok(
      g.svm,
      g.payer,
      [
        instructions.createSettingsTransaction({
          settingsPda: g.addresses.settings,
          transactionIndex: index,
          creator: g.members[2]!.publicKey,
          rentPayer: g.payer.publicKey,
          actions: [
            ...groupLeaveActions({
              addresses: g.addresses,
              members: g.members.map((m) => m.publicKey),
              leaver: g.members[2]!.publicKey,
              ...leave(g, 2),
            }),
            {
              __kind: "AddSigner",
              newSigner: {
                key: stranger,
                permissions: types.Permissions.all(),
              },
            },
          ],
        }),
        instructions.createProposal({
          settingsPda: g.addresses.settings,
          transactionIndex: index,
          creator: g.members[2]!.publicKey,
          rentPayer: g.payer.publicKey,
        }),
      ],
      [g.members[2]!],
    );
    const confirm = [
      buildConfirmLeave({
        addresses: g.addresses,
        transactionIndex: index,
        signer: g.members[0]!.publicKey,
      }),
    ];
    expect(
      checkGroupMessage(wire(g, confirm), {
        ...leaveCheck(g, 0, 2, index),
        kind: "confirm-leave",
        staged: staged(g, index),
      }),
    ).toBe("The change waiting is not this member leaving");
    expect(
      checkGroupMessage(wire(g, confirm), {
        ...leaveCheck(g, 0, 2, index),
        kind: "confirm-leave",
        staged: null,
      }),
    ).toBe("The change waiting is not this member leaving");
  });

  it("refuses a member list that is not the group's signers", () => {
    const g = group(3);
    const index = nextSettingsIndex(g);
    const stranger = Keypair.generate().publicKey;
    const listed = [g.members[0]!.publicKey, stranger, g.members[2]!.publicKey];
    const request = buildLeaveGroup({
      addresses: g.addresses,
      members: listed,
      leaver: g.members[2]!.publicKey,
      ...leave(g, 2),
      transactionIndex: index,
      rentPayer: g.payer.publicKey,
    });
    expect(
      checkGroupMessage(wire(g, request), {
        ...leaveCheck(g, 2, 2, index),
        members: listed.map((signer, position) => ({ signer, position })),
        kind: "leave",
      }),
    ).toBe("These are not the group's members");
  });

  it("lets the member leaving finish it themselves", () => {
    const g = group(3);
    const index = nextSettingsIndex(g);
    ok(
      g.svm,
      g.payer,
      buildLeaveGroup({
        addresses: g.addresses,
        members: g.members.map((m) => m.publicKey),
        leaver: g.members[2]!.publicKey,
        ...leave(g, 2),
        transactionIndex: index,
        rentPayer: g.payer.publicKey,
      }),
      [g.members[2]!],
    );
    ok(
      g.svm,
      g.payer,
      [
        buildConfirmLeave({
          addresses: g.addresses,
          transactionIndex: index,
          signer: g.members[1]!.publicKey,
        }),
      ],
      [g.members[1]!],
    );
    waitOutTimeLock(g);
    const finish = buildFinishLeave({
      addresses: g.addresses,
      transactionIndex: index,
      signer: g.members[2]!.publicKey,
      ...leave(g, 2),
      rentCollector: g.payer.publicKey,
    });
    expect(
      checkGroupMessage(wire(g, finish), {
        ...leaveCheck(g, 2, 2, index),
        kind: "finish-leave",
        staged: staged(g, index),
      }),
    ).toBeNull();
    ok(g.svm, g.payer, finish, [g.members[2]!]);
    const settings = decode<{ signers: { key: PublicKey }[] }>(
      g.svm,
      g.addresses.settings,
      accounts.Settings,
    );
    expect(settings.signers.map((s) => s.key.toBase58()).sort()).toEqual(
      [g.members[0]!, g.members[1]!].map((m) => m.publicKey.toBase58()).sort(),
    );
  });

  it("fits a five-member leave in one transaction", () => {
    const g = group(5);
    const request = buildLeaveGroup({
      addresses: g.addresses,
      members: g.members.map((m) => m.publicKey),
      leaver: g.members[4]!.publicKey,
      ...leave(g, 4),
      transactionIndex: nextSettingsIndex(g),
      rentPayer: g.payer.publicKey,
    });
    const message = new TransactionMessage({
      payerKey: g.payer.publicKey,
      recentBlockhash: g.svm.latestBlockhash(),
      instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000 }),
        ...request,
      ],
    }).compileToV0Message();
    expect(
      new VersionedTransaction(message).serialize().length,
    ).toBeLessThanOrEqual(1232);
    ok(g.svm, g.payer, request, [g.members[4]!]);
  });

  it("checks a leave the way a phone does, where a slice of a Buffer is a plain byte array", () => {
    const g = group(3);
    const index = nextSettingsIndex(g);
    ok(
      g.svm,
      g.payer,
      buildLeaveGroup({
        addresses: g.addresses,
        members: g.members.map((m) => m.publicKey),
        leaver: g.members[2]!.publicKey,
        ...leave(g, 2),
        transactionIndex: index,
        rentPayer: g.payer.publicKey,
      }),
      [g.members[2]!],
    );
    const confirm = [
      buildConfirmLeave({
        addresses: g.addresses,
        transactionIndex: index,
        signer: g.members[0]!.publicKey,
      }),
    ];
    const finish = buildFinishLeave({
      addresses: g.addresses,
      transactionIndex: index,
      signer: g.members[1]!.publicKey,
      ...leave(g, 2),
      rentCollector: g.payer.publicKey,
    });
    const confirmCheck = {
      ...leaveCheck(g, 0, 2, index),
      kind: "confirm-leave" as const,
      staged: staged(g, index),
    };
    const finishCheck = {
      ...leaveCheck(g, 1, 2, index),
      kind: "finish-leave" as const,
      staged: staged(g, index),
    };
    const confirmWire = wire(g, confirm);
    const finishWire = wire(g, finish);

    vi.spyOn(Buffer.prototype, "subarray").mockImplementation(function (
      this: Buffer,
      ...range: unknown[]
    ) {
      const [start = 0, end = this.length] = range as (number | undefined)[];
      const from = Math.max(0, Math.min(start, this.length));
      const to = Math.max(from, Math.min(end, this.length));
      return new Uint8Array(
        this.buffer,
        this.byteOffset + from,
        to - from,
      ) as unknown as Buffer;
    });
    try {
      expect(checkGroupMessage(confirmWire, confirmCheck)).toBeNull();
      expect(checkGroupMessage(finishWire, finishCheck)).toBeNull();
      expect(
        checkGroupMessage(confirmWire, {
          ...confirmCheck,
          leaver: g.members[1]!.publicKey,
          policyAccounts: leaveCheck(g, 0, 1, index).policyAccounts,
        }),
      ).toBe("The change waiting is not this member leaving");
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("keeps at least two members", () => {
    const g = group(2);
    expect(() =>
      groupLeaveActions({
        addresses: g.addresses,
        members: g.members.map((m) => m.publicKey),
        leaver: g.members[1]!.publicKey,
        ...leave(g, 1),
      }),
    ).toThrow("a group keeps at least 2 members");
  });

  it("refuses a group whose money account someone else can use", () => {
    const g = group(2);
    const address = groupCashAddress(g.addresses.settings, g.mint);
    const outsider = Keypair.generate().publicKey.toBuffer();
    const changed = (change: (data: Buffer) => void) => {
      const read = groupAccounts(g);
      const data = Buffer.from(g.svm.getAccount(address)!.data);
      change(data);
      return checkGroupAccounts(
        { ...read, cash: { ...read.cash!, data } },
        termsOf(g),
        true,
      );
    };
    expect(changed(() => {})).toBeNull();
    const usable = "Someone outside the group can use its money account";
    expect(
      changed((data) => {
        data.writeUInt32LE(1, 72);
        outsider.copy(data, 76);
        data.writeBigUInt64LE(1n, 121);
      }),
    ).toBe(usable);
    expect(
      changed((data) => {
        data.writeUInt32LE(1, 129);
        outsider.copy(data, 133);
      }),
    ).toBe(usable);
    expect(changed((data) => void outsider.copy(data, 32))).toBe(
      "The group does not own its money account",
    );
    expect(
      checkGroupAccounts({ ...groupAccounts(g), cash: null }, termsOf(g), true),
    ).toBeNull();
  });

  it("lets each member spend alone up to their own limit and no further", () => {
    const g = group(3);
    ok(g.svm, g.payer, [memberSpend(g, 1, 30_000_000n)], [g.members[1]!]);
    expect(tokenBalance(g.svm, g.outsiderCash)).toBe(30_000_000n);
    expect(
      failed(
        send(g.svm, g.payer, [memberSpend(g, 1, 30_000_000n)], [g.members[1]!])
          .result,
      ),
    ).toBe(true);
    // Another member's limit is their own.
    ok(g.svm, g.payer, [memberSpend(g, 2, 50_000_000n)], [g.members[2]!]);
    expect(tokenBalance(g.svm, g.outsiderCash)).toBe(80_000_000n);
    // A member cannot draw on someone else's limit.
    const stolen = memberSpend(g, 0, 1_000_000n);
    stolen.keys[stolen.keys.findIndex((k) => k.isSigner)]!.pubkey =
      g.members[1]!.publicKey;
    expect(failed(send(g.svm, g.payer, [stolen], [g.members[1]!]).result)).toBe(
      true,
    );
  });

  it("holds a large payment for a second member, who approves and sends it later", () => {
    const g = group(3);
    const index = nextPaymentIndex(g);
    const transfers = [transfer(g, 400_000_000n)];
    ok(
      g.svm,
      g.payer,
      buildProposeGroupPayment({
        addresses: g.addresses,
        policy: g.policies.shared,
        transactionIndex: index,
        proposer: g.members[0]!.publicKey,
        rentPayer: g.payer.publicKey,
        transfers,
      }),
      [g.members[0]!],
    );
    expect(tokenBalance(g.svm, g.outsiderCash)).toBe(0n);
    const stored = g.svm.getAccount(
      deriveGroupPaymentAddress(g.policies.shared, index),
    )!;
    expect(
      Buffer.from(
        readGroupPaymentMessage({ ...stored, data: Buffer.from(stored.data) })!,
      ).equals(Buffer.from(groupPaymentMessage(g.addresses, transfers))),
    ).toBe(true);
    // The proposer approving again changes nothing, and executing on one approval fails.
    const early = buildApproveGroupPayment({
      addresses: g.addresses,
      policy: g.policies.shared,
      transactionIndex: index,
      approver: g.members[0]!.publicKey,
      transfers,
    });
    expect(failed(send(g.svm, g.payer, early, [g.members[0]!]).result)).toBe(
      true,
    );
    // Someone outside the group cannot cast the second vote.
    const stranger = Keypair.generate();
    g.svm.airdrop(stranger.publicKey, BigInt(LAMPORTS_PER_SOL));
    expect(
      failed(
        send(
          g.svm,
          g.payer,
          [
            instructions.approveProposal({
              settingsPda: g.policies.shared,
              transactionIndex: index,
              signer: stranger.publicKey,
            }),
          ],
          [stranger],
        ).result,
      ),
    ).toBe(true);
    const clock = g.svm.getClock();
    clock.unixTimestamp += 3600n * 5n;
    g.svm.setClock(clock);
    const before = g.svm.getBalance(g.payer.publicKey)!;
    ok(
      g.svm,
      g.payer,
      [
        ...buildApproveGroupPayment({
          addresses: g.addresses,
          policy: g.policies.shared,
          transactionIndex: index,
          approver: g.members[2]!.publicKey,
          transfers,
        }),
        buildCloseGroupPayment({
          policy: g.policies.shared,
          transactionIndex: index,
          rentCollector: g.payer.publicKey,
        }),
      ],
      [g.members[2]!],
    );
    expect(tokenBalance(g.svm, g.outsiderCash)).toBe(400_000_000n);
    expect(tokenBalance(g.svm, g.cash)).toBe(600_000_000n);
    // The rent of both proposal accounts comes back in the same transaction.
    expect(g.svm.getBalance(g.payer.publicKey)!).toBeGreaterThan(before);
    expect(
      g.svm.getAccount(deriveGroupPaymentAddress(g.policies.shared, index)),
    ).toBeNull();
  });

  it("lets two members move the group's dollars, never hand the account to someone", () => {
    const g = group(3);
    const token = (data: number[], keys: PublicKey[]) =>
      new TransactionInstruction({
        programId: TOKEN_PROGRAM,
        keys: [
          ...keys.map((pubkey) => ({
            pubkey,
            isSigner: false,
            isWritable: true,
          })),
          { pubkey: g.addresses.vault, isSigner: true, isWritable: false },
        ],
        data: Buffer.from(data),
      });
    const amount = [0, 0, 0, 0, 0, 0, 0, 1];
    const other = Keypair.generate().publicKey;
    const otherCash = Keypair.generate().publicKey;
    const otherOut = Keypair.generate().publicKey;
    writeAccount(
      g.svm,
      other,
      TOKEN_PROGRAM,
      Buffer.from(g.svm.getAccount(g.mint)!.data),
    );
    writeTokenAccount(g.svm, otherCash, other, g.addresses.vault, 5n);
    writeTokenAccount(g.svm, otherOut, other, g.outsider, 0n);
    const before = Buffer.from(g.svm.getAccount(g.cash)!.data);
    for (const ix of [
      token([4, ...amount], [g.cash, g.outsider]),
      token([13, ...amount, 6], [g.cash, g.mint, g.outsider]),
      token([6, 2, 1, ...g.outsider.toBytes()], [g.cash]),
      transferChecked({
        source: otherCash,
        mint: other,
        destination: otherOut,
        authority: g.addresses.vault,
        amount: 5n,
        decimals: 6,
        tokenProgram: TOKEN_PROGRAM,
      }),
    ]) {
      const terms = {
        addresses: g.addresses,
        policy: g.policies.shared,
        transactionIndex: nextPaymentIndex(g),
        transfers: [ix],
      };
      const proposed = send(
        g.svm,
        g.payer,
        buildProposeGroupPayment({
          ...terms,
          proposer: g.members[0]!.publicKey,
          rentPayer: g.payer.publicKey,
        }),
        [g.members[0]!],
      );
      const approved = send(
        g.svm,
        g.payer,
        buildApproveGroupPayment({
          ...terms,
          approver: g.members[1]!.publicKey,
        }),
        [g.members[1]!],
      );
      expect(failed(proposed.result) || failed(approved.result)).toBe(true);
    }
    expect(Buffer.from(g.svm.getAccount(g.cash)!.data).equals(before)).toBe(
      true,
    );
    expect(tokenBalance(g.svm, otherOut)).toBe(0n);
  });

  it("lets a second member decline, and a declined payment never moves money", () => {
    const g = group(2);
    const index = nextPaymentIndex(g);
    const transfers = [transfer(g, 200_000_000n)];
    ok(
      g.svm,
      g.payer,
      buildProposeGroupPayment({
        addresses: g.addresses,
        policy: g.policies.shared,
        transactionIndex: index,
        proposer: g.members[0]!.publicKey,
        rentPayer: g.payer.publicKey,
        transfers,
      }),
      [g.members[0]!],
    );
    // With two people one decline settles it, so its rent comes back in the
    // same transaction.
    ok(
      g.svm,
      g.payer,
      [
        buildDeclineGroupPayment({
          policy: g.policies.shared,
          transactionIndex: index,
          signer: g.members[1]!.publicKey,
        }),
        buildCloseGroupPayment({
          policy: g.policies.shared,
          transactionIndex: index,
          rentCollector: g.payer.publicKey,
        }),
      ],
      [g.members[1]!],
    );
    expect(
      g.svm.getAccount(deriveGroupPaymentAddress(g.policies.shared, index)),
    ).toBeNull();
    expect(
      failed(
        send(
          g.svm,
          g.payer,
          buildApproveGroupPayment({
            addresses: g.addresses,
            policy: g.policies.shared,
            transactionIndex: index,
            approver: g.members[1]!.publicKey,
            transfers,
          }),
          [g.members[1]!],
        ).result,
      ),
    ).toBe(true);
    expect(tokenBalance(g.svm, g.cash)).toBe(1_000_000_000n);
  });

  it("treats one decline in a bigger group as a vote, so another member can still approve", () => {
    const g = group(3);
    const index = nextPaymentIndex(g);
    const transfers = [transfer(g, 300_000_000n)];
    ok(
      g.svm,
      g.payer,
      buildProposeGroupPayment({
        addresses: g.addresses,
        policy: g.policies.shared,
        transactionIndex: index,
        proposer: g.members[0]!.publicKey,
        rentPayer: g.payer.publicKey,
        transfers,
      }),
      [g.members[0]!],
    );
    ok(
      g.svm,
      g.payer,
      [
        buildDeclineGroupPayment({
          policy: g.policies.shared,
          transactionIndex: index,
          signer: g.members[1]!.publicKey,
        }),
      ],
      [g.members[1]!],
    );
    const proposal = g.svm.getAccount(
      getProposalPda({
        settingsPda: g.policies.shared,
        transactionIndex: index,
      })[0],
    )!;
    const state = decodeProposal({
      ...proposal,
      data: Buffer.from(proposal.data),
    });
    expect(state.status).toBe("Active");
    expect(state.rejected).toEqual([g.members[1]!.publicKey.toBase58()]);
    ok(
      g.svm,
      g.payer,
      [
        ...buildApproveGroupPayment({
          addresses: g.addresses,
          policy: g.policies.shared,
          transactionIndex: index,
          approver: g.members[2]!.publicKey,
          transfers,
        }),
        buildCloseGroupPayment({
          policy: g.policies.shared,
          transactionIndex: index,
          rentCollector: g.payer.publicKey,
        }),
      ],
      [g.members[2]!],
    );
    expect(tokenBalance(g.svm, g.outsiderCash)).toBe(300_000_000n);
  });

  it("swaps a lost member's key with two other members after the lock, and not with one", () => {
    const g = group(3);
    const [first, second, lost] = g.members as [Keypair, Keypair, Keypair];
    const replacement = Keypair.generate();
    const settingsState = () =>
      decode<{
        transactionIndex: { toString(): string };
        signers: { key: PublicKey }[];
      }>(g.svm, g.addresses.settings, accounts.Settings);
    const index = BigInt(settingsState().transactionIndex.toString()) + 1n;
    ok(
      g.svm,
      g.payer,
      [
        instructions.createSettingsTransaction({
          settingsPda: g.addresses.settings,
          transactionIndex: index,
          creator: first.publicKey,
          rentPayer: g.payer.publicKey,
          actions: [
            {
              __kind: "AddSigner",
              newSigner: {
                key: replacement.publicKey,
                permissions: types.Permissions.all(),
              },
            },
            { __kind: "RemoveSigner", oldSigner: lost.publicKey },
          ],
        }),
        instructions.createProposal({
          settingsPda: g.addresses.settings,
          transactionIndex: index,
          creator: first.publicKey,
          rentPayer: g.payer.publicKey,
        }),
        instructions.approveProposal({
          settingsPda: g.addresses.settings,
          transactionIndex: index,
          signer: first.publicKey,
        }),
      ],
      [first],
    );
    const execute = instructions.executeSettingsTransaction({
      settingsPda: g.addresses.settings,
      transactionIndex: index,
      signer: first.publicKey,
      rentPayer: g.payer.publicKey,
      policies: [],
    });
    const clock = g.svm.getClock();
    clock.unixTimestamp += BigInt(TIME_LOCK + 10);
    g.svm.setClock(clock);
    // One approval is not enough, however long it waits.
    expect(failed(send(g.svm, g.payer, [execute], [first]).result)).toBe(true);
    ok(
      g.svm,
      g.payer,
      [
        instructions.approveProposal({
          settingsPda: g.addresses.settings,
          transactionIndex: index,
          signer: second.publicKey,
        }),
      ],
      [second],
    );
    // The second approval restarts nothing, but the lock runs from it.
    expect(failed(send(g.svm, g.payer, [execute], [first]).result)).toBe(true);
    const later = g.svm.getClock();
    later.unixTimestamp += BigInt(TIME_LOCK + 10);
    g.svm.setClock(later);
    ok(g.svm, g.payer, [execute], [first]);
    expect(
      settingsState()
        .signers.map((x) => x.key.toBase58())
        .sort(),
    ).toEqual(
      [first.publicKey, second.publicKey, replacement.publicKey]
        .map((k) => k.toBase58())
        .sort(),
    );
  });
});
