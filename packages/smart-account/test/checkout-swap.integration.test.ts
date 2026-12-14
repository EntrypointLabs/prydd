/*
 * Proves the one-signature checkout-swap policy against the deployed Squads
 * bytecode and live Jupiter routes: any token in, the settlement asset out,
 * and nothing leaving the Account except to Prydd's settlement account.
 *
 *   RPC_URL=<mainnet rpc> node test/fixtures/fetch-program.mjs
 *   RPC_URL=<mainnet rpc> node test/fixtures/fetch-jupiter.mjs
 *
 * Without the fixtures the suite skips.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  type Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { accounts } from "@sqds/smart-account";
import { LiteSVM } from "./litesvm.js";
import { describe, expect, it } from "vitest";

import {
  ABOVE_LIMIT_PROGRAM_ALLOWLIST,
  associatedTokenAddress,
  buildApproveSettingsChange,
  buildCheckoutSwap,
  buildCreateAccount,
  buildCreateSpendingLimitPolicy,
  buildExecuteSettingsChange,
  buildProvisionAccount,
  buildAddCheckoutSwapPolicy,
  buildMoveCheckoutSwapPolicy,
  buildRotatePrimarySigner,
  CHECKOUT_SWAP_CONSTRAINTS,
  decodeSpendingLimit,
  derivePolicyAddress,
  fetchCheckoutSwapPolicy,
  JUPITER_ROUTE_ACCOUNTS,
  minimumAmountOut,
  SETTINGS_TIME_LOCK_SECONDS,
  TOKEN_ACCOUNT_RENT_LAMPORTS,
  TOKEN_PROGRAM_ID,
  underCheckoutSwapPolicy,
  type AccountAddresses,
} from "../src/index.js";

const FIXTURES = join(import.meta.dirname, "fixtures");
const PROGRAM_SO = join(FIXTURES, "program.so");
const PROGRAM_CONFIG = join(FIXTURES, "program-config.json");
const BONK_TO_USDC = join(FIXTURES, "jupiter", "bonk-to-usdc.json");
const USDC_TO_SOL = join(FIXTURES, "jupiter", "usdc-to-sol.json");
const HAVE_FIXTURES = [
  PROGRAM_SO,
  PROGRAM_CONFIG,
  BONK_TO_USDC,
  USDC_TO_SOL,
].every((path) => existsSync(path));

const SQUADS = new PublicKey("SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG");
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const LOOKUP_TABLE_PROGRAM = "AddressLookupTab1e1111111111111111111111111";
const MAX_TRANSACTION_BYTES = 1232;
const TOKEN_ACCOUNT_LEN = 165;
const CHECKOUT_POLICY_SEED = 3n;

interface Snapshot {
  settingsSeed: string;
  vault: string;
  slot: number;
  unixTimestamp: number;
  inputMint: string;
  outputMint: string;
  amountIn: string;
  quotedAmountOut: string;
  slippageBps: number;
  route: {
    programId: string;
    data: string;
    accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  };
  accounts: {
    address: string;
    owner: string;
    lamports: number;
    data: string;
  }[];
  programs: { address: string; elf: string }[];
}

interface Harness {
  svm: LiteSVM;
  addresses: AccountAddresses;
  primary: Keypair;
  approval: Keypair;
  recovery: Keypair;
  feePayer: Keypair;
  snapshot: Snapshot;
  route: TransactionInstruction;
  lookupTables: AddressLookupTableAccount[];
  settlementOwner: Keypair;
  settlementAccount: PublicKey;
  checkoutPolicy: PublicKey;
  guard: Keypair;
  /** Who signs under the checkout policy: the passkey, plus the guard if any. */
  checkoutSigners: Keypair[];
}

const failed = (result: unknown): boolean =>
  typeof (result as { err?: unknown })?.err === "function";

const logsOf = (result: unknown): string =>
  (result as { meta?: () => { logs: () => string[] } })
    .meta?.()
    .logs()
    .join("\n") ?? "";

function send(h: Harness, ixs: TransactionInstruction[], signers: Keypair[]) {
  const message = new TransactionMessage({
    payerKey: h.feePayer.publicKey,
    recentBlockhash: h.svm.latestBlockhash(),
    instructions: ixs,
  }).compileToV0Message(h.lookupTables);
  const tx = new VersionedTransaction(message);
  tx.sign([h.feePayer, ...signers]);
  expect(tx.serialize().length).toBeLessThanOrEqual(MAX_TRANSACTION_BYTES);
  const result = h.svm.sendTransaction(tx);
  h.svm.expireBlockhash();
  return result;
}

function tokenAccount(
  svm: LiteSVM,
  address: PublicKey,
  mint: PublicKey,
  owner: PublicKey,
  amount: bigint,
) {
  const data = Buffer.alloc(TOKEN_ACCOUNT_LEN);
  mint.toBuffer().copy(data, 0);
  owner.toBuffer().copy(data, 32);
  data.writeBigUInt64LE(amount, 64);
  data.writeUInt8(1, 108);
  svm.setAccount(address, {
    lamports: Number(TOKEN_ACCOUNT_RENT_LAMPORTS),
    data,
    owner: TOKEN_PROGRAM_ID,
    executable: false,
    rentEpoch: 0,
  });
}

function balanceOf(h: Harness, address: PublicKey): bigint {
  const account = h.svm.getAccount(address);
  return account ? Buffer.from(account.data).readBigUInt64LE(64) : 0n;
}

const vaultAta = (h: Harness, mint: PublicKey) =>
  associatedTokenAddress(h.addresses.vault, mint, TOKEN_PROGRAM_ID);

/**
 * An existing Account, provisioned the way enrolment does, then given the
 * checkout-swap policy through a settings change that waits out the lock.
 */
function setUp(path: string, { atSignup = false } = {}): Harness {
  const snapshot = JSON.parse(readFileSync(path, "utf8")) as Snapshot;
  const svm = new LiteSVM();
  svm.addProgramFromFile(SQUADS, PROGRAM_SO);

  const raw = JSON.parse(readFileSync(PROGRAM_CONFIG, "utf8"));
  svm.setAccount(new PublicKey(raw.address), {
    lamports: Number(raw.lamports),
    data: Buffer.from(raw.data, "base64"),
    owner: new PublicKey(raw.owner),
    executable: false,
    rentEpoch: 0,
  });
  const [programConfig] = accounts.ProgramConfig.fromAccountInfo({
    data: Buffer.from(raw.data, "base64"),
  } as never);

  const primary = Keypair.generate();
  const approval = Keypair.generate();
  const recovery = Keypair.generate();
  const feePayer = Keypair.generate();
  const settlementOwner = Keypair.generate();
  const guard = Keypair.generate();
  for (const kp of [primary, feePayer]) {
    svm.airdrop(kp.publicKey, BigInt(10 * LAMPORTS_PER_SOL));
  }
  svm.airdrop(programConfig.treasury, BigInt(LAMPORTS_PER_SOL));

  const { instruction, addresses } = buildCreateAccount({
    signers: [
      { role: "primary", address: primary.publicKey },
      { role: "approval", address: approval.publicKey },
      { role: "recovery", address: recovery.publicKey },
    ],
    creator: primary.publicKey,
    treasury: programConfig.treasury,
    settingsSeed: BigInt(snapshot.settingsSeed),
    timeLockSeconds: 0,
  });
  if (addresses.vault.toBase58() !== snapshot.vault) {
    throw new Error("snapshot taken for a different program config; refetch");
  }

  const settlementAccount = associatedTokenAddress(
    settlementOwner.publicKey,
    USDC,
    TOKEN_PROGRAM_ID,
  );
  const h: Harness = {
    svm,
    addresses,
    primary,
    approval,
    recovery,
    feePayer,
    snapshot,
    route: new TransactionInstruction({
      programId: new PublicKey(snapshot.route.programId),
      data: Buffer.from(snapshot.route.data, "base64"),
      keys: snapshot.route.accounts.map((a) => ({
        ...a,
        pubkey: new PublicKey(a.pubkey),
      })),
    }),
    lookupTables: [],
    settlementOwner,
    settlementAccount,
    checkoutPolicy: derivePolicyAddress(
      addresses.settings,
      CHECKOUT_POLICY_SEED,
    ),
    guard,
    checkoutSigners: [primary, guard],
  };

  const created = send(h, [instruction], [primary]);
  if (failed(created)) throw new Error(`create failed\n${logsOf(created)}`);

  const { propose, policies } = buildProvisionAccount({
    addresses,
    spendingLimitSeed: 1n,
    aboveLimitSeed: 2n,
    terms: {
      mint: USDC,
      maxPerUse: 1_000_000_000n,
      maxPerPeriod: 1_000_000_000n,
      period: "Daily",
      destinations: [],
    },
    primary: primary.publicKey,
    approval: approval.publicKey,
    proposer: primary.publicKey,
    transactionIndex: 1n,
    timeLockSeconds: SETTINGS_TIME_LOCK_SECONDS,
    checkoutSwap: atSignup
      ? {
          seed: CHECKOUT_POLICY_SEED,
          guard: guard.publicKey,
          terms: checkoutTerms(addresses, settlementAccount),
        }
      : undefined,
  });
  // With the checkout rule the change no longer fits beside its approvals,
  // so signup writes the change first, then proposes, approves and executes
  // it. Still one approval-key signature.
  if (atSignup) {
    const proposed = send(h, [propose[0]!], [primary]);
    if (failed(proposed))
      throw new Error(`propose failed\n${logsOf(proposed)}`);
  }
  const provisioned = send(
    h,
    [
      // Three policies in one change outgrow the default 32 KiB heap.
      ...(atSignup
        ? [ComputeBudgetProgram.requestHeapFrame({ bytes: 256 * 1024 })]
        : []),
      ...(atSignup ? propose.slice(1) : propose),
      ...[primary, approval].map((s) =>
        buildApproveSettingsChange({
          addresses,
          transactionIndex: 1n,
          signer: s.publicKey,
        }),
      ),
      buildExecuteSettingsChange({
        addresses,
        transactionIndex: 1n,
        signer: primary.publicKey,
        policies,
      }),
    ],
    [primary, approval],
  );
  if (failed(provisioned)) {
    throw new Error(`provisioning failed\n${logsOf(provisioned)}`);
  }

  for (const program of snapshot.programs) {
    svm.addProgram(
      new PublicKey(program.address),
      Buffer.from(program.elf, "base64"),
    );
  }
  for (const account of snapshot.accounts) {
    const data = Buffer.from(account.data, "base64");
    svm.setAccount(new PublicKey(account.address), {
      lamports: account.lamports,
      data,
      owner: new PublicKey(account.owner),
      executable: false,
      rentEpoch: 0,
    });
    if (account.owner === LOOKUP_TABLE_PROGRAM) {
      h.lookupTables.push(
        new AddressLookupTableAccount({
          key: new PublicKey(account.address),
          state: AddressLookupTableAccount.deserialize(data),
        }),
      );
    }
  }
  tokenAccount(svm, settlementAccount, USDC, settlementOwner.publicKey, 0n);

  setClock(h, snapshot.unixTimestamp);
  return h;
}

function checkoutTerms(
  addresses: AccountAddresses,
  settlementAccount: PublicKey,
) {
  return {
    vaultSettlementAccount: associatedTokenAddress(
      addresses.vault,
      USDC,
      TOKEN_PROGRAM_ID,
    ),
    settlementMint: USDC,
    settlementAccount,
  };
}

function setClock(h: Harness, unixTimestamp: number) {
  const clock = h.svm.getClock();
  clock.slot = BigInt(h.snapshot.slot) + 1n;
  clock.unixTimestamp = BigInt(unixTimestamp);
  h.svm.setClock(clock);
  h.svm.expireBlockhash();
}

/** The settings change an existing Account goes through to gain the policy. */
function addCheckoutPolicy(
  h: Harness,
  {
    waitOutLock = true,
    transactionIndex = 2n,
    seed = CHECKOUT_POLICY_SEED,
  } = {},
) {
  h.checkoutPolicy = derivePolicyAddress(h.addresses.settings, seed);
  const { propose } = buildAddCheckoutSwapPolicy({
    addresses: h.addresses,
    seed,
    guard: h.guard.publicKey,
    terms: checkoutTerms(h.addresses, h.settlementAccount),
    primary: h.primary.publicKey,
    proposer: h.primary.publicKey,
    transactionIndex,
  });
  const proposed = send(
    h,
    [
      ...propose,
      ...[h.primary, h.approval].map((s) =>
        buildApproveSettingsChange({
          addresses: h.addresses,
          transactionIndex,
          signer: s.publicKey,
        }),
      ),
    ],
    [h.primary, h.approval],
  );
  if (failed(proposed)) throw new Error(`propose failed\n${logsOf(proposed)}`);

  if (waitOutLock) {
    setClock(h, h.snapshot.unixTimestamp + SETTINGS_TIME_LOCK_SECONDS + 1);
  }
  return executeCreation(h, transactionIndex, h.checkoutPolicy);
}

function executeCreation(
  h: Harness,
  transactionIndex: bigint,
  policy: PublicKey,
) {
  return send(
    h,
    [
      buildExecuteSettingsChange({
        addresses: h.addresses,
        transactionIndex,
        signer: h.primary.publicKey,
        policies: [policy],
      }),
    ],
    [h.primary],
  );
}

/**
 * Stages another Spending Limit at `seed`, the way an Account that set its
 * limit again after removing it does.
 */
function stageLimit(h: Harness, seed: bigint, transactionIndex: bigint) {
  const { policy, propose } = buildCreateSpendingLimitPolicy({
    addresses: h.addresses,
    policySeed: seed,
    terms: {
      mint: USDC,
      maxPerUse: 1_000_000n,
      maxPerPeriod: 1_000_000n,
      period: "Daily",
      destinations: [],
    },
    limitSigner: h.primary.publicKey,
    proposer: h.primary.publicKey,
    transactionIndex,
  });
  const staged = send(
    h,
    [
      ...propose,
      ...[h.primary, h.approval].map((s) =>
        buildApproveSettingsChange({
          addresses: h.addresses,
          transactionIndex,
          signer: s.publicKey,
        }),
      ),
    ],
    [h.primary, h.approval],
  );
  if (failed(staged)) throw new Error(`limit failed\n${logsOf(staged)}`);
  return policy;
}

/**
 * Stages a passkey recovery the way the backend does: the approval key
 * proposes and approves the checkout-swap move, then the rotation one index
 * above it, and the recovery key votes for both. Returns the executes, which
 * the caller sends once the lock has run.
 */
function stageRecovery(h: Harness, newPrimary: PublicKey) {
  const approve = (transactionIndex: bigint, signer: Keypair) =>
    buildApproveSettingsChange({
      addresses: h.addresses,
      transactionIndex,
      signer: signer.publicKey,
    });
  const move = buildMoveCheckoutSwapPolicy({
    addresses: h.addresses,
    seed: CHECKOUT_POLICY_SEED,
    guard: h.guard.publicKey,
    terms: checkoutTerms(h.addresses, h.settlementAccount),
    newPrimary,
    proposer: h.approval.publicKey,
    rentPayer: h.feePayer.publicKey,
    transactionIndex: 2n,
  });
  const moved = send(
    h,
    [...move.propose, approve(2n, h.approval)],
    [h.approval],
  );
  if (failed(moved)) throw new Error(`move failed\n${logsOf(moved)}`);

  const spendingLimitPolicy = derivePolicyAddress(h.addresses.settings, 1n);
  const limit = h.svm.getAccount(spendingLimitPolicy)!;
  const rotation = buildRotatePrimarySigner({
    addresses: h.addresses,
    oldPrimary: h.primary.publicKey,
    newPrimary,
    approval: h.approval.publicKey,
    signers: [
      { key: h.primary.publicKey, permissions: { mask: 7 } },
      { key: h.approval.publicKey, permissions: { mask: 7 } },
      { key: h.recovery.publicKey, permissions: { mask: 2 } },
    ],
    spendingLimitSeed: 1n,
    currentLimit: decodeSpendingLimit(spendingLimitPolicy, {
      ...limit,
      data: Buffer.from(limit.data),
    } as never),
    aboveLimitSeed: 2n,
    proposer: h.approval.publicKey,
    rentPayer: h.feePayer.publicKey,
    transactionIndex: 3n,
  });
  const rotated = send(
    h,
    [...rotation.propose, approve(3n, h.approval)],
    [h.approval],
  );
  if (failed(rotated)) throw new Error(`rotation failed\n${logsOf(rotated)}`);

  const voted = send(
    h,
    [approve(2n, h.recovery), approve(3n, h.recovery)],
    [h.recovery],
  );
  if (failed(voted)) throw new Error(`recovery vote failed\n${logsOf(voted)}`);

  const execute = (transactionIndex: bigint, policies: PublicKey[]) =>
    buildExecuteSettingsChange({
      addresses: h.addresses,
      transactionIndex,
      signer: h.approval.publicKey,
      rentPayer: h.feePayer.publicKey,
      policies,
    });
  return {
    move: execute(2n, move.policies),
    rotation: execute(3n, rotation.policies),
  };
}

function payWith(h: Harness, signers: Keypair[]) {
  return send(
    h,
    [
      buildCheckoutSwap({
        addresses: h.addresses,
        policy: h.checkoutPolicy,
        signers: signers.map((k) => k.publicKey),
        route: h.route,
        settlementMint: USDC,
        settlementAccount: h.settlementAccount,
        decimals: 6,
        amount: owed(h),
      }),
    ],
    signers,
  );
}

function vaultSignedRoute(h: Harness): TransactionInstruction {
  return new TransactionInstruction({
    programId: h.route.programId,
    data: h.route.data,
    keys: h.route.keys.map((key) =>
      key.pubkey.equals(h.addresses.vault)
        ? { ...key, isSigner: true, isWritable: true }
        : key,
    ),
  });
}

function routeWith(
  h: Harness,
  position: number,
  pubkey: PublicKey,
): TransactionInstruction {
  const route = vaultSignedRoute(h);
  route.keys[position] = { ...route.keys[position]!, pubkey };
  return route;
}

function fundSwap(h: Harness) {
  const input = new PublicKey(h.snapshot.inputMint);
  tokenAccount(
    h.svm,
    vaultAta(h, input),
    input,
    h.addresses.vault,
    BigInt(h.snapshot.amountIn),
  );
  tokenAccount(h.svm, vaultAta(h, USDC), USDC, h.addresses.vault, 0n);
}

function owed(h: Harness): bigint {
  return minimumAmountOut(
    BigInt(h.snapshot.quotedAmountOut),
    h.snapshot.slippageBps,
  );
}

function transferChecked(
  source: PublicKey,
  mint: PublicKey,
  destination: PublicKey,
  authority: PublicKey,
  amount: bigint,
  decimals: number,
) {
  const data = Buffer.alloc(10);
  data.writeUInt8(12, 0);
  data.writeBigUInt64LE(amount, 1);
  data.writeUInt8(decimals, 9);
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: true },
    ],
    data,
  });
}

describe.skipIf(!HAVE_FIXTURES)("paying a merchant from any held token", () => {
  it("is there from signup for a new Account, with no wait", () => {
    const h = setUp(BONK_TO_USDC, { atSignup: true });
    fundSwap(h);
    const amount = owed(h);
    const result = send(
      h,
      [
        buildCheckoutSwap({
          addresses: h.addresses,
          policy: h.checkoutPolicy,
          signers: h.checkoutSigners.map((k) => k.publicKey),
          route: h.route,
          settlementMint: USDC,
          settlementAccount: h.settlementAccount,
          decimals: 6,
          amount,
        }),
      ],
      h.checkoutSigners,
    );
    expect(failed(result), logsOf(result)).toBe(false);
    expect(balanceOf(h, h.settlementAccount)).toBe(amount);
  });

  it("is told apart from the two spending rules, before and after it moves", async () => {
    const h = setUp(BONK_TO_USDC, { atSignup: true });
    const connection = {
      getAccountInfo: (address: PublicKey) => {
        const account = h.svm.getAccount(address);
        return Promise.resolve(
          account && {
            ...account,
            data: Buffer.from(account.data),
            owner: new PublicKey(account.owner),
          },
        );
      },
    } as unknown as Connection;
    const held = { policy: h.checkoutPolicy, settings: h.addresses.settings };
    const read = (policy: PublicKey) =>
      fetchCheckoutSwapPolicy(connection, policy);

    await expect(read(h.checkoutPolicy)).resolves.toEqual(held);
    for (const seed of [1n, 2n]) {
      const rule = derivePolicyAddress(h.addresses.settings, seed);
      expect(h.svm.getAccount(rule)).not.toBeNull();
      await expect(read(rule)).resolves.toBeNull();
    }
    await expect(read(h.addresses.settings)).resolves.toBeNull();
    await expect(read(Keypair.generate().publicKey)).resolves.toBeNull();

    const staged = stageRecovery(h, Keypair.generate().publicKey);
    setClock(h, h.snapshot.unixTimestamp + SETTINGS_TIME_LOCK_SECONDS + 1);
    const landed = send(h, [staged.move, staged.rotation], [h.approval]);
    expect(failed(landed), logsOf(landed)).toBe(false);
    await expect(read(h.checkoutPolicy)).resolves.toEqual(held);
  });

  it("moves to the recovered passkey in the same wait as the recovery", () => {
    const h = setUp(BONK_TO_USDC, { atSignup: true });
    const newPrimary = Keypair.generate();
    const staged = stageRecovery(h, newPrimary.publicKey);

    setClock(h, h.snapshot.unixTimestamp + SETTINGS_TIME_LOCK_SECONDS + 1);
    const landed = send(h, [staged.move, staged.rotation], [h.approval]);
    expect(failed(landed), logsOf(landed)).toBe(false);

    fundSwap(h);
    const old = payWith(h, [h.primary, h.guard]);
    expect(failed(old)).toBe(true);
    const paid = payWith(h, [newPrimary, h.guard]);
    expect(failed(paid), logsOf(paid)).toBe(false);
    expect(balanceOf(h, h.settlementAccount)).toBe(owed(h));
  });

  it("strands the move if the recovery lands before it", () => {
    const h = setUp(BONK_TO_USDC, { atSignup: true });
    const staged = stageRecovery(h, Keypair.generate().publicKey);

    setClock(h, h.snapshot.unixTimestamp + SETTINGS_TIME_LOCK_SECONDS + 1);
    const result = send(h, [staged.rotation, staged.move], [h.approval]);
    expect(logsOf(result)).toContain("StaleProposal");
    expect(failed(result)).toBe(true);
  });

  it("cannot gain the policy before the Settings time lock has passed", () => {
    const h = setUp(BONK_TO_USDC);
    const result = addCheckoutPolicy(h, { waitOutLock: false });
    expect(logsOf(result)).toContain("TimeLockNotReleased");
    expect(failed(result)).toBe(true);
  });

  it("pays from the next free seed when a Spending Limit took the usual one", () => {
    const h = setUp(BONK_TO_USDC);
    const limit = stageLimit(h, CHECKOUT_POLICY_SEED, 2n);
    setClock(h, h.snapshot.unixTimestamp + SETTINGS_TIME_LOCK_SECONDS + 1);
    const set = executeCreation(h, 2n, limit);
    expect(failed(set), logsOf(set)).toBe(false);

    const later = h.snapshot.unixTimestamp + SETTINGS_TIME_LOCK_SECONDS + 1;
    const early = addCheckoutPolicy(h, {
      waitOutLock: false,
      transactionIndex: 3n,
      seed: 4n,
    });
    expect(logsOf(early)).toContain("TimeLockNotReleased");
    setClock(h, later + SETTINGS_TIME_LOCK_SECONDS + 1);
    const added = executeCreation(h, 3n, h.checkoutPolicy);
    expect(failed(added), logsOf(added)).toBe(false);

    fundSwap(h);
    const paid = payWith(h, [h.primary, h.guard]);
    expect(failed(paid), logsOf(paid)).toBe(false);
    expect(balanceOf(h, h.settlementAccount)).toBe(owed(h));
  });

  it("cannot land beside a waiting limit that was promised the same seed", () => {
    const h = setUp(BONK_TO_USDC);
    const limit = stageLimit(h, CHECKOUT_POLICY_SEED, 2n);
    const added = addCheckoutPolicy(h, { transactionIndex: 3n });
    expect(failed(added), logsOf(added)).toBe(false);
    const second = executeCreation(h, 2n, limit);
    expect(logsOf(second)).toContain("MissingAccount");
    expect(failed(second)).toBe(true);
  });

  it("swaps BONK to USDC and pays Prydd settlement with the passkey alone", () => {
    const h = setUp(BONK_TO_USDC);
    const added = addCheckoutPolicy(h);
    expect(failed(added), logsOf(added)).toBe(false);
    fundSwap(h);

    const amount = owed(h);
    const result = send(
      h,
      [
        buildCheckoutSwap({
          addresses: h.addresses,
          policy: h.checkoutPolicy,
          signers: h.checkoutSigners.map((k) => k.publicKey),
          route: h.route,
          settlementMint: USDC,
          settlementAccount: h.settlementAccount,
          decimals: 6,
          amount,
        }),
      ],
      h.checkoutSigners,
    );
    expect(failed(result), logsOf(result)).toBe(false);
    expect(balanceOf(h, h.settlementAccount)).toBe(amount);
    expect(balanceOf(h, vaultAta(h, new PublicKey(h.snapshot.inputMint)))).toBe(
      0n,
    );
  });

  it("refuses paying anyone other than Prydd settlement", () => {
    const h = setUp(BONK_TO_USDC);
    expect(failed(addCheckoutPolicy(h))).toBe(false);
    fundSwap(h);

    const thief = Keypair.generate().publicKey;
    const thiefAta = associatedTokenAddress(thief, USDC, TOKEN_PROGRAM_ID);
    tokenAccount(h.svm, thiefAta, USDC, thief, 0n);

    const result = send(
      h,
      [
        buildCheckoutSwap({
          addresses: h.addresses,
          policy: h.checkoutPolicy,
          signers: h.checkoutSigners.map((k) => k.publicKey),
          route: h.route,
          settlementMint: USDC,
          settlementAccount: thiefAta,
          decimals: 6,
          amount: owed(h),
        }),
      ],
      h.checkoutSigners,
    );
    expect(logsOf(result)).toContain(
      "ProgramInteractionAccountConstraintViolated",
    );
    expect(failed(result)).toBe(true);
    expect(balanceOf(h, thiefAta)).toBe(0n);
  });

  it("refuses a route that pays out anything but USDC", () => {
    const h = setUp(USDC_TO_SOL);
    expect(failed(addCheckoutPolicy(h))).toBe(false);
    tokenAccount(
      h.svm,
      vaultAta(h, USDC),
      USDC,
      h.addresses.vault,
      BigInt(h.snapshot.amountIn),
    );

    const result = send(
      h,
      [
        underCheckoutSwapPolicy(
          [vaultSignedRoute(h)],
          [CHECKOUT_SWAP_CONSTRAINTS.jupiterRoute],
          {
            addresses: h.addresses,
            policy: h.checkoutPolicy,
            signers: h.checkoutSigners.map((k) => k.publicKey),
          },
        ),
      ],
      h.checkoutSigners,
    );
    expect(logsOf(result)).toContain(
      "ProgramInteractionAccountConstraintViolated",
    );
    expect(failed(result)).toBe(true);
    expect(balanceOf(h, vaultAta(h, USDC))).toBe(BigInt(h.snapshot.amountIn));
  });

  it("refuses moving the held token itself out of the Account", () => {
    const h = setUp(BONK_TO_USDC);
    expect(failed(addCheckoutPolicy(h))).toBe(false);
    fundSwap(h);
    const bonk = new PublicKey(h.snapshot.inputMint);
    const thief = Keypair.generate().publicKey;
    const thiefAta = associatedTokenAddress(thief, bonk, TOKEN_PROGRAM_ID);
    tokenAccount(h.svm, thiefAta, bonk, thief, 0n);

    const result = send(
      h,
      [
        underCheckoutSwapPolicy(
          [
            transferChecked(
              vaultAta(h, bonk),
              bonk,
              thiefAta,
              h.addresses.vault,
              BigInt(h.snapshot.amountIn),
              5,
            ),
          ],
          [CHECKOUT_SWAP_CONSTRAINTS.settlementTransfer],
          {
            addresses: h.addresses,
            policy: h.checkoutPolicy,
            signers: h.checkoutSigners.map((k) => k.publicKey),
          },
        ),
      ],
      h.checkoutSigners,
    );
    expect(logsOf(result)).toContain(
      "ProgramInteractionAccountConstraintViolated",
    );
    expect(failed(result)).toBe(true);
    expect(balanceOf(h, thiefAta)).toBe(0n);
  });

  it("refuses granting anyone an allowance over the Account's tokens", () => {
    const h = setUp(BONK_TO_USDC);
    expect(failed(addCheckoutPolicy(h))).toBe(false);
    fundSwap(h);
    const bonk = new PublicKey(h.snapshot.inputMint);

    const approveData = Buffer.alloc(9);
    approveData.writeUInt8(4, 0);
    approveData.writeBigUInt64LE(BigInt(h.snapshot.amountIn), 1);
    const approve = new TransactionInstruction({
      programId: TOKEN_PROGRAM_ID,
      keys: [
        { pubkey: vaultAta(h, bonk), isSigner: false, isWritable: true },
        // Positions 1 and 2 dressed up as the pinned mint and destination.
        { pubkey: USDC, isSigner: false, isWritable: false },
        { pubkey: h.settlementAccount, isSigner: false, isWritable: false },
        { pubkey: h.addresses.vault, isSigner: true, isWritable: true },
      ],
      data: approveData,
    });

    const result = send(
      h,
      [
        underCheckoutSwapPolicy(
          [approve],
          [CHECKOUT_SWAP_CONSTRAINTS.settlementTransfer],
          {
            addresses: h.addresses,
            policy: h.checkoutPolicy,
            signers: h.checkoutSigners.map((k) => k.publicKey),
          },
        ),
      ],
      h.checkoutSigners,
    );
    expect(logsOf(result)).toContain("ProgramInteractionInvalidNumericValue");
    expect(failed(result)).toBe(true);
  });

  it("refuses the passkey alone under the two-signature policy", () => {
    const h = setUp(BONK_TO_USDC);
    fundSwap(h);
    const result = send(
      h,
      [
        underCheckoutSwapPolicy(
          [vaultSignedRoute(h)],
          [
            ABOVE_LIMIT_PROGRAM_ALLOWLIST.findIndex((p) =>
              p.equals(h.route.programId),
            ),
          ],
          {
            addresses: h.addresses,
            policy: derivePolicyAddress(h.addresses.settings, 2n),
            signers: [h.primary.publicKey],
          },
        ),
      ],
      [h.primary],
    );
    expect(logsOf(result)).toContain("InvalidSignerCount");
    expect(failed(result)).toBe(true);
  });
  it("refuses a route that pays its output to someone else", () => {
    const h = setUp(BONK_TO_USDC);
    expect(failed(addCheckoutPolicy(h))).toBe(false);
    fundSwap(h);
    const thief = Keypair.generate().publicKey;
    const thiefAta = associatedTokenAddress(thief, USDC, TOKEN_PROGRAM_ID);
    tokenAccount(h.svm, thiefAta, USDC, thief, 0n);

    const result = send(
      h,
      [
        underCheckoutSwapPolicy(
          [routeWith(h, JUPITER_ROUTE_ACCOUNTS.destination, thiefAta)],
          [CHECKOUT_SWAP_CONSTRAINTS.jupiterRoute],
          {
            addresses: h.addresses,
            policy: h.checkoutPolicy,
            signers: h.checkoutSigners.map((k) => k.publicKey),
          },
        ),
      ],
      h.checkoutSigners,
    );
    expect(logsOf(result)).toContain(
      "ProgramInteractionAccountConstraintViolated",
    );
    expect(failed(result)).toBe(true);
    expect(balanceOf(h, thiefAta)).toBe(0n);
  });

  it("refuses a route that takes a platform fee", () => {
    const h = setUp(BONK_TO_USDC);
    expect(failed(addCheckoutPolicy(h))).toBe(false);
    fundSwap(h);
    const thief = Keypair.generate().publicKey;
    const thiefAta = associatedTokenAddress(thief, USDC, TOKEN_PROGRAM_ID);
    tokenAccount(h.svm, thiefAta, USDC, thief, 0n);

    const result = send(
      h,
      [
        underCheckoutSwapPolicy(
          [routeWith(h, JUPITER_ROUTE_ACCOUNTS.platformFee, thiefAta)],
          [CHECKOUT_SWAP_CONSTRAINTS.jupiterRoute],
          {
            addresses: h.addresses,
            policy: h.checkoutPolicy,
            signers: h.checkoutSigners.map((k) => k.publicKey),
          },
        ),
      ],
      h.checkoutSigners,
    );
    expect(logsOf(result)).toContain(
      "ProgramInteractionAccountConstraintViolated",
    );
    expect(failed(result)).toBe(true);
  });

  describe("the Prydd guard key", () => {
    it("is the second signature a payment needs", () => {
      const h = setUp(BONK_TO_USDC);
      const added = addCheckoutPolicy(h);
      expect(failed(added), logsOf(added)).toBe(false);
      fundSwap(h);
      const amount = owed(h);
      const result = send(
        h,
        [
          buildCheckoutSwap({
            addresses: h.addresses,
            policy: h.checkoutPolicy,
            signers: [h.primary.publicKey, h.guard.publicKey],
            route: h.route,
            settlementMint: USDC,
            settlementAccount: h.settlementAccount,
            decimals: 6,
            amount,
          }),
        ],
        [h.primary, h.guard],
      );
      expect(failed(result), logsOf(result)).toBe(false);
      expect(balanceOf(h, h.settlementAccount)).toBe(amount);
    });

    it("refuses a stolen passkey on its own", () => {
      const h = setUp(BONK_TO_USDC);
      expect(failed(addCheckoutPolicy(h))).toBe(false);
      fundSwap(h);
      const result = send(
        h,
        [
          buildCheckoutSwap({
            addresses: h.addresses,
            policy: h.checkoutPolicy,
            signers: [h.primary.publicKey],
            route: h.route,
            settlementMint: USDC,
            settlementAccount: h.settlementAccount,
            decimals: 6,
            amount: owed(h),
          }),
        ],
        [h.primary],
      );
      expect(logsOf(result)).toContain("InvalidSignerCount");
      expect(failed(result)).toBe(true);
    });
  });
});
