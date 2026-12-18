/*
 * A scheduled Spend, run against the deployed Squads bytecode of both clusters.
 *
 * The design rests on three things the program and runtime have to agree to:
 * a two-signature Spend executes inside a durable-nonce transaction, it stays
 * valid long after any recent blockhash would have expired, and closing the
 * nonce voids it. Mainnet and devnet run different builds of the program, so
 * each claim is checked against both.
 *
 * Run `node test/fixtures/fetch-clusters.mjs` once to populate the fixtures;
 * without them the suite skips.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  ComputeBudgetProgram,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { accounts } from "@sqds/smart-account";
import { beforeAll, describe, expect, it } from "vitest";

import {
  associatedTokenAddress,
  buildApproveSettingsChange,
  buildAuthorizeNonce,
  buildCloseNonce,
  buildCreateAccount,
  buildCreateNonceAccount,
  buildExecuteSettingsChange,
  buildProvisionAccount,
  buildSpend,
  derivePolicyAddress,
  describeTransaction,
  maxScheduledTransferFee,
  NONCE_ACCOUNT_SPACE,
  readNonce,
  wrapWithNonce,
  type AccountAddresses,
} from "../src/index.js";
import { LiteSVM } from "./litesvm.js";

const PROGRAM_ADDRESS = new PublicKey(
  "SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG",
);
const TOKEN_PROGRAM = new PublicKey(
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
);
const LIMIT_POLICY_SEED = 1n;
const ABOVE_LIMIT_POLICY_SEED = 2n;
const TIME_LOCK = 86_400;
const DECIMALS = 6;

/** The programs the device key's Turnkey policy lets it sign for. */
const APPROVAL_SIGNER_PROGRAMS = new Set([
  PROGRAM_ADDRESS.toBase58(),
  "11111111111111111111111111111111",
  TOKEN_PROGRAM.toBase58(),
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  "ComputeBudget111111111111111111111111111111",
]);

const CLUSTERS = ["mainnet", "devnet"] as const;
const fixtures = (cluster: string) =>
  join(import.meta.dirname, "fixtures", "clusters", cluster);
const haveFixtures = (cluster: string) =>
  existsSync(join(fixtures(cluster), "program.so")) &&
  existsSync(join(fixtures(cluster), "program-config.json"));

const failed = (result: unknown): boolean =>
  typeof (result as { err?: unknown })?.err === "function";

function logsOf(result: unknown): string {
  const meta = (result as { meta?: () => { logs(): string[] } }).meta?.();
  return meta ? meta.logs().slice(-6).join(" | ") : String(result);
}

interface Harness {
  svm: LiteSVM;
  addresses: AccountAddresses;
  abovePolicy: PublicKey;
  primary: Keypair;
  approval: Keypair;
  feePayer: Keypair;
  mint: PublicKey;
}

function send(
  svm: LiteSVM,
  payer: Keypair,
  ixs: TransactionInstruction[],
  signers: Keypair[],
  recentBlockhash = svm.latestBlockhash(),
) {
  const tx = new VersionedTransaction(
    new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash,
      instructions: ixs,
    }).compileToV0Message(),
  );
  tx.sign(signers);
  return svm.sendTransaction(tx);
}

function writeMint(svm: LiteSVM, mint: PublicKey) {
  const data = Buffer.alloc(82);
  data.writeUInt8(DECIMALS, 44);
  data.writeUInt8(1, 45);
  svm.setAccount(mint, {
    lamports: Number(svm.minimumBalanceForRentExemption(82n)),
    data,
    owner: TOKEN_PROGRAM,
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
  svm.setAccount(address, {
    lamports: Number(svm.minimumBalanceForRentExemption(165n)),
    data,
    owner: TOKEN_PROGRAM,
    executable: false,
    rentEpoch: 0,
  });
}

function tokenBalance(svm: LiteSVM, address: PublicKey): bigint | null {
  const account = svm.getAccount(address);
  return account ? Buffer.from(account.data).readBigUInt64LE(64) : null;
}

/** An Account as provisioned: 24h-locked Settings plus the above-limit policy. */
function setUp(cluster: string): Harness {
  const svm = new LiteSVM().withLegacyRent();
  svm.addProgramFromFile(
    PROGRAM_ADDRESS,
    join(fixtures(cluster), "program.so"),
  );
  const raw = JSON.parse(
    readFileSync(join(fixtures(cluster), "program-config.json"), "utf8"),
  );
  const configAddress = new PublicKey(raw.address);
  svm.setAccount(configAddress, {
    lamports: Number(raw.lamports),
    data: Buffer.from(raw.data, "base64"),
    owner: new PublicKey(raw.owner),
    executable: false,
    rentEpoch: 0,
  });
  const config = accounts.ProgramConfig.fromAccountInfo({
    ...svm.getAccount(configAddress)!,
    data: Buffer.from(svm.getAccount(configAddress)!.data),
  })[0];

  const primary = Keypair.generate();
  const approval = Keypair.generate();
  const recovery = Keypair.generate();
  const feePayer = Keypair.generate();
  for (const kp of [primary, approval, feePayer]) {
    svm.airdrop(kp.publicKey, BigInt(10 * LAMPORTS_PER_SOL));
  }
  svm.airdrop(config.treasury, BigInt(LAMPORTS_PER_SOL));

  const { instruction, addresses } = buildCreateAccount({
    signers: [
      { role: "primary", address: primary.publicKey },
      { role: "approval", address: approval.publicKey },
      { role: "recovery", address: recovery.publicKey },
    ],
    creator: primary.publicKey,
    treasury: config.treasury,
    settingsSeed: BigInt(config.smartAccountIndex.toString()) + 1n,
    timeLockSeconds: 0,
  });
  if (failed(send(svm, primary, [instruction], [primary]))) {
    throw new Error(`${cluster}: account creation failed`);
  }

  // Provisioned as production does it: both policies and the 24h lock in one
  // change, executed in one transaction while the lock is still zero.
  const { propose, policies } = buildProvisionAccount({
    addresses,
    spendingLimitSeed: LIMIT_POLICY_SEED,
    aboveLimitSeed: ABOVE_LIMIT_POLICY_SEED,
    terms: {
      mint: PublicKey.default,
      maxPerUse: BigInt(LAMPORTS_PER_SOL),
      maxPerPeriod: BigInt(LAMPORTS_PER_SOL),
      period: "Daily",
      destinations: [],
    },
    primary: primary.publicKey,
    approval: approval.publicKey,
    proposer: primary.publicKey,
    transactionIndex: 1n,
    timeLockSeconds: TIME_LOCK,
  });
  const provisioned = send(
    svm,
    primary,
    [
      ...propose,
      ...[primary, approval].map((signer) =>
        buildApproveSettingsChange({
          addresses,
          transactionIndex: 1n,
          signer: signer.publicKey,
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
    throw new Error(`${cluster}: provisioning failed: ${logsOf(provisioned)}`);
  }

  const mint = Keypair.generate().publicKey;
  writeMint(svm, mint);
  writeTokenAccount(
    svm,
    associatedTokenAddress(addresses.vault, mint, TOKEN_PROGRAM),
    mint,
    addresses.vault,
    500_000_000n,
  );

  return {
    svm,
    addresses,
    abovePolicy: derivePolicyAddress(
      addresses.settings,
      ABOVE_LIMIT_POLICY_SEED,
    ),
    primary,
    approval,
    feePayer,
    mint,
  };
}

/** Prydd opens a nonce the primary signer holds, paying its rent. */
/**
 * Opened as the backend opens one: held by the fee payer, which paid the rent,
 * then handed to the primary signer once the Consumer has signed. Handing it
 * over leaves the stored value alone, so a Spend signed before the hand-over
 * stays pinned to it.
 */
function openNonce(h: Harness): PublicKey {
  const nonce = Keypair.generate();
  const ixs = buildCreateNonceAccount({
    payer: h.feePayer.publicKey,
    nonce: nonce.publicKey,
    authority: h.feePayer.publicKey,
    lamports: Number(
      h.svm.minimumBalanceForRentExemption(BigInt(NONCE_ACCOUNT_SPACE)),
    ),
  });
  const result = send(h.svm, h.feePayer, ixs, [h.feePayer, nonce]);
  if (failed(result)) throw new Error("could not open the nonce");

  const before = nonceOf(h, nonce.publicKey)!.value;
  const handOver = send(
    h.svm,
    h.feePayer,
    [
      buildAuthorizeNonce({
        nonce: nonce.publicKey,
        authority: h.feePayer.publicKey,
        newAuthority: h.primary.publicKey,
      }),
    ],
    [h.feePayer],
  );
  if (failed(handOver)) throw new Error("could not hand the nonce over");
  const after = nonceOf(h, nonce.publicKey)!;
  if (after.value !== before || !after.authority.equals(h.primary.publicKey)) {
    throw new Error("handing the nonce over changed its value");
  }
  return nonce.publicKey;
}

function nonceOf(h: Harness, nonce: PublicKey) {
  const account = h.svm.getAccount(nonce);
  return account ? readNonce(account.data) : null;
}

/**
 * The scheduled Spend as the backend builds it: priority fee and the Spend,
 * wrapped in advance and hand-over, pinned to the nonce's stored value, fee
 * payer first. Signed by both of the Account's keys now; the fee payer signs
 * on the day.
 */
function presign(
  h: Harness,
  nonce: PublicKey,
  destination: PublicKey,
  amount: bigint,
) {
  const spend = buildSpend({
    addresses: h.addresses,
    request: { mint: h.mint, amount, destination },
    route: { kind: "two-signature", reason: "in-app", policy: h.abovePolicy },
    signers: [h.primary.publicKey, h.approval.publicKey],
    decimals: DECIMALS,
    tokenProgram: TOKEN_PROGRAM,
  });
  const instructions = wrapWithNonce({
    nonce,
    authority: h.primary.publicKey,
    reclaimer: h.feePayer.publicKey,
    inner: [
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000 }),
      spend,
    ],
  });
  const tx = new VersionedTransaction(
    new TransactionMessage({
      payerKey: h.feePayer.publicKey,
      recentBlockhash: nonceOf(h, nonce)!.value,
      instructions,
    }).compileToV0Message(),
  );
  tx.sign([h.approval, h.primary]);
  return tx;
}

/** Days pass: the slot moves far past any recent blockhash's lifetime. */
function letDaysPass(h: Harness) {
  for (let i = 0; i < 3; i++) h.svm.expireBlockhash();
  const clock = h.svm.getClock();
  clock.slot += 216_000n * 30n;
  clock.unixTimestamp += 30n * 86_400n;
  h.svm.setClock(clock);
  h.svm.warpToSlot(clock.slot);
}

for (const cluster of CLUSTERS) {
  describe.skipIf(!haveFixtures(cluster))(
    `a scheduled Spend on the ${cluster} Squads build`,
    () => {
      let h: Harness;
      beforeAll(() => {
        h = setUp(cluster);
      });

      it("executes a two-signature Spend inside a durable-nonce transaction, a month later", () => {
        const nonce = openNonce(h);
        const destination = Keypair.generate().publicKey;
        const destinationTokens = associatedTokenAddress(
          destination,
          h.mint,
          TOKEN_PROGRAM,
        );
        writeTokenAccount(h.svm, destinationTokens, h.mint, destination, 0n);
        const before = nonceOf(h, nonce)!;
        const tx = presign(h, nonce, destination, 250_000_000n);

        letDaysPass(h);
        tx.sign([h.feePayer]);
        const result = h.svm.sendTransaction(tx);

        expect(failed(result)).toBe(false);
        expect(tokenBalance(h.svm, destinationTokens)).toBe(250_000_000n);
        const after = nonceOf(h, nonce)!;
        expect(after.value).not.toBe(before.value);
        // Handed over, so the fee payer can take its rent back.
        expect(after.authority.equals(h.feePayer.publicKey)).toBe(true);

        // It cannot run twice: the nonce it was pinned to has moved.
        h.svm.expireBlockhash();
        expect(failed(h.svm.sendTransaction(tx))).toBe(true);
        expect(tokenBalance(h.svm, destinationTokens)).toBe(250_000_000n);

        // The fee payer closes the used nonce on its own and gets the rent.
        h.svm.expireBlockhash();
        const lamports = h.svm.getBalance(nonce)!;
        const payerBefore = h.svm.getBalance(h.feePayer.publicKey)!;
        const reclaim = send(
          h.svm,
          h.feePayer,
          [
            buildCloseNonce({
              nonce,
              authority: h.feePayer.publicKey,
              to: h.feePayer.publicKey,
              lamports: Number(lamports),
            }),
          ],
          [h.feePayer],
        );
        expect(failed(reclaim)).toBe(false);
        expect(h.svm.getAccount(nonce)).toBeNull();
        expect(h.svm.getBalance(h.feePayer.publicKey)! - payerBefore).toBe(
          lamports - 5_000n,
        );
      });

      it("refuses to close the nonce in the same transaction that advanced it", () => {
        // Why the Spend hands the nonce over instead of closing it itself.
        const nonce = openNonce(h);
        const lamports = Number(h.svm.getBalance(nonce)!);
        const advanceThenClose = wrapWithNonce({
          nonce,
          authority: h.primary.publicKey,
          reclaimer: h.feePayer.publicKey,
          inner: [],
        }).slice(0, 1);
        advanceThenClose.push(
          buildCloseNonce({
            nonce,
            authority: h.primary.publicKey,
            to: h.feePayer.publicKey,
            lamports,
          }),
        );
        const result = send(
          h.svm,
          h.feePayer,
          advanceThenClose,
          [h.feePayer, h.primary],
          nonceOf(h, nonce)!.value,
        );
        expect(failed(result)).toBe(true);
      });

      it("is voided when the primary signer closes the nonce", () => {
        const nonce = openNonce(h);
        const destination = Keypair.generate().publicKey;
        const destinationTokens = associatedTokenAddress(
          destination,
          h.mint,
          TOKEN_PROGRAM,
        );
        writeTokenAccount(h.svm, destinationTokens, h.mint, destination, 0n);
        const tx = presign(h, nonce, destination, 10_000_000n);

        // Cancel: one signature from the primary, the fee payer pays and is
        // paid the rent back. Not in the blockhash the nonce was opened
        // under, which the runtime refuses like a close right after an
        // advance; any real cancel comes later than that.
        h.svm.expireBlockhash();
        const payerBefore = h.svm.getBalance(h.feePayer.publicKey)!;
        const lamports = h.svm.getBalance(nonce)!;
        const cancel = send(
          h.svm,
          h.feePayer,
          [
            buildCloseNonce({
              nonce,
              authority: h.primary.publicKey,
              to: h.feePayer.publicKey,
              lamports: Number(lamports),
            }),
          ],
          [h.feePayer, h.primary],
        );
        expect(failed(cancel)).toBe(false);
        expect(h.svm.getAccount(nonce)).toBeNull();
        expect(h.svm.getBalance(h.feePayer.publicKey)! - payerBefore).toBe(
          lamports - 10_000n,
        );

        h.svm.expireBlockhash();
        tx.sign([h.feePayer]);
        expect(failed(h.svm.sendTransaction(tx))).toBe(true);
        expect(tokenBalance(h.svm, destinationTokens)).toBe(0n);
      });

      it("fails whole, leaving the payment approved, when the balance is short", () => {
        const nonce = openNonce(h);
        const destination = Keypair.generate().publicKey;
        writeTokenAccount(
          h.svm,
          associatedTokenAddress(destination, h.mint, TOKEN_PROGRAM),
          h.mint,
          destination,
          0n,
        );
        const before = nonceOf(h, nonce)!;
        const tx = presign(h, nonce, destination, 10_000_000_000n);
        tx.sign([h.feePayer]);

        // Simulated first, as the job does. A refused simulation leaves the
        // nonce where it was, so topping up and trying again still works.
        const simulated = h.svm.simulateTransaction(tx);
        expect(failed(simulated)).toBe(true);
        expect(nonceOf(h, nonce)!.value).toBe(before.value);
        expect(nonceOf(h, nonce)!.authority.equals(h.primary.publicKey)).toBe(
          true,
        );
      });

      it("pays the recipient and Prydd's fee in SOL in one scheduled Spend", () => {
        const nonce = openNonce(h);
        const destination = Keypair.generate().publicKey;
        h.svm.airdrop(h.addresses.vault, BigInt(2 * LAMPORTS_PER_SOL));
        const amount = BigInt(LAMPORTS_PER_SOL);
        const fee = maxScheduledTransferFee(amount);
        const spend = buildSpend({
          addresses: h.addresses,
          request: { mint: PublicKey.default, amount, destination },
          route: {
            kind: "two-signature",
            reason: "in-app",
            policy: h.abovePolicy,
          },
          signers: [h.primary.publicKey, h.approval.publicKey],
          decimals: 9,
          fee: { destination: h.feePayer.publicKey, amount: fee },
        });
        const tx = new VersionedTransaction(
          new TransactionMessage({
            payerKey: h.feePayer.publicKey,
            recentBlockhash: nonceOf(h, nonce)!.value,
            instructions: wrapWithNonce({
              nonce,
              authority: h.primary.publicKey,
              reclaimer: h.feePayer.publicKey,
              inner: [spend],
            }),
          }).compileToV0Message(),
        );
        tx.sign([h.approval, h.primary]);

        const described = describeTransaction(
          Buffer.from(tx.serialize()).toString("base64"),
          {
            addresses: { vault: h.addresses.vault },
            aboveLimitPolicy: h.abovePolicy,
            maxFee: fee,
          },
        );
        expect(described).toMatchObject({ kind: "spend", mint: "SOL", fee });

        letDaysPass(h);
        const payerBefore = h.svm.getBalance(h.feePayer.publicKey)!;
        tx.sign([h.feePayer]);
        expect(failed(h.svm.sendTransaction(tx))).toBe(false);
        expect(h.svm.getBalance(destination)).toBe(amount);
        expect(h.svm.getBalance(h.feePayer.publicKey)! - payerBefore).toBe(
          fee - 15_000n,
        );
      });

      it("is read by the phone as the Spend it is, and only the device key's programs", () => {
        const nonce = openNonce(h);
        const destination = Keypair.generate().publicKey;
        const tx = presign(h, nonce, destination, 1_000_000n);
        const base64 = Buffer.from(tx.serialize()).toString("base64");

        const described = describeTransaction(base64, {
          addresses: { vault: h.addresses.vault },
          aboveLimitPolicy: h.abovePolicy,
        });
        expect(described.kind).toBe("spend");
        if (described.kind !== "spend") return;
        expect(described.amount).toBe(1_000_000n);
        expect(described.route).toBe("above-limit");
        expect(described.durableNonce?.account.equals(nonce)).toBe(true);
        expect(
          described.durableNonce?.authority.equals(h.primary.publicKey),
        ).toBe(true);

        const keys = tx.message.staticAccountKeys;
        for (const ix of tx.message.compiledInstructions) {
          expect(
            APPROVAL_SIGNER_PROGRAMS.has(keys[ix.programIdIndex]!.toBase58()),
          ).toBe(true);
        }
      });
    },
  );
}
