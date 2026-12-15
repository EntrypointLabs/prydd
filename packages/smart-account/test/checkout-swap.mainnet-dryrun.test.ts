/*
 * Pays a merchant from BONK, JUP and WIF against live mainnet, without sending
 * anything to mainnet: live Jupiter quotes and routes, live pool and lookup
 * table state, executed locally in LiteSVM on the deployed Squads bytecode.
 *
 * The backend's own code builds everything: the signup provisioning steps,
 * the checkout-swap build loop, the V0 compile with its size check, the
 * guard's pinned signature, and the pool-to-merchant forward. Only the chain
 * underneath is swapped: reads go to mainnet RPC, simulation and execution go
 * to LiteSVM, and accounts are copied in from mainnet the first time a
 * transaction names them.
 *
 *   MAINNET_DRYRUN=1 HELIUS_RPC_URL=<mainnet rpc> npx vitest run test/checkout-swap.mainnet-dryrun.test.ts
 *
 * SQUADS_FIXTURES=<dir holding program.so and program-config.json> runs the
 * same payments on another Squads build, such as devnet's.
 *
 * Each venue in DRYRUN_VENUES (comma-separated Jupiter labels) also gets a
 * payment with every quote restricted to it, so a venue Jupiter rarely picks
 * is still proved. A venue Jupiter offers no route into USDC through skips.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { getBase58Decoder } from "@solana/kit";
import {
  AddressLookupTableAccount,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { accounts } from "@sqds/smart-account";
import { FailedTransactionMetadata, LiteSVM } from "./litesvm.js";
import { afterAll, describe, expect, it, vi } from "vitest";

// The backend imports the package by name, which can resolve to another
// checkout's build; point every copy at the source under test.
const backendPackage = await vi.hoisted(async () => {
  const { existsSync } = await import("node:fs");
  const { createRequire } = await import("node:module");
  const { join } = await import("node:path");
  // Located by folder rather than resolved, so a dist that is missing or
  // mid-rebuild cannot fail the suite before its skip check runs.
  const lookup =
    createRequire(
      join(import.meta.dirname, "../../../apps/backend/package.json"),
    ).resolve.paths("@prydd/smart-account") ?? [];
  const root =
    lookup
      .map((dir) => join(dir, "@prydd/smart-account"))
      .find((dir) => existsSync(dir)) ?? join(import.meta.dirname, "..");
  return {
    cjs: join(root, "dist/index.cjs"),
    esm: join(root, "dist/index.mjs"),
  };
});
vi.mock("@prydd/smart-account", () => vi.importActual("../src/index.js"));
vi.mock(backendPackage.esm, () => vi.importActual("../src/index.js"));
vi.mock(backendPackage.cjs, () => vi.importActual("../src/index.js"));
// Provisioning pulls in analytics, which this suite never reports to.
vi.mock("posthog-node", () => ({ PostHog: class {} }));

import {
  associatedTokenAddress,
  deriveAccountAddresses,
  JUPITER_SHARED_ROUTE_DISCRIMINATOR,
  TOKEN_PROGRAM_ID,
} from "../src/index.js";
import { Web3ProvisioningChain } from "../../../apps/backend/src/account/provisioning-chain.web3";
import { ProvisioningService } from "../../../apps/backend/src/account/provisioning.service";
import { PRICE_BUFFER } from "../../../apps/backend/src/coingecko/payable-holding";
import { CheckoutSwapUnavailableError } from "../../../apps/backend/src/checkout-swap/checkout-swap.errors";
import { CheckoutSwapService } from "../../../apps/backend/src/checkout-swap/checkout-swap.service";
import type { RankedOption } from "../../../apps/backend/src/checkout-swap/pay-options";
import { CheckoutGuardSigner } from "../../../apps/backend/src/settlement/checkout-guard.signer";
import { CheckoutSwapSettlement } from "../../../apps/backend/src/settlement/checkout-swap-settlement";
import { JupiterSwapAdapter } from "../../../apps/backend/src/swap/jupiter-swap.adapter";
import { NoSwapRouteError } from "../../../apps/backend/src/swap/swap.errors";
import { Web3SwapChain } from "../../../apps/backend/src/swap/swap-chain.web3";
import type { SwapPrice } from "../../../apps/backend/src/swap/swap.interface";

const RPC = process.env.HELIUS_RPC_URL;
const FIXTURES =
  process.env.SQUADS_FIXTURES ?? join(import.meta.dirname, "fixtures");
const PROGRAM_SO = join(FIXTURES, "program.so");
const PROGRAM_CONFIG = join(FIXTURES, "program-config.json");
const ENABLED =
  process.env.MAINNET_DRYRUN === "1" &&
  !!RPC &&
  existsSync(PROGRAM_SO) &&
  existsSync(PROGRAM_CONFIG);

const SQUADS = new PublicKey("SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG");
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const UPGRADEABLE_LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const LOADER_V2 = "BPFLoader2111111111111111111111111111111111";
const PROGRAM_DATA_HEADER = 45;
const MAX_TRANSACTION_BYTES = 1232;
const ORDER_RAW = 3_000_000n;
const ORDER_USD = 3;

const TOKENS = [
  { symbol: "BONK", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { symbol: "JUP", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" },
  { symbol: "WIF", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm" },
];
const DECIMALS: Record<string, number> = { BONK: 5, JUP: 6, WIF: 6 };

const ROUTE_INSTRUCTIONS: Record<string, string> = {
  [Buffer.from(JUPITER_SHARED_ROUTE_DISCRIMINATOR).toString("hex")]:
    "shared_accounts_route",
  e517cb977ae3ad2a: "route",
};

const base58 = getBase58Decoder();

function configOf(values: Record<string, unknown>) {
  return {
    get: (key: string) => values[key],
    getOrThrow: (key: string) => {
      if (values[key] === undefined) throw new Error(`missing config ${key}`);
      return values[key];
    },
  } as never;
}

/**
 * Mainnet underneath LiteSVM: an account a transaction names is copied from
 * mainnet the first time it is missing locally, and the clock follows the
 * slot it was read at so venues that check staleness accept it.
 */
class MainnetBackedSvm {
  readonly svm = new LiteSVM();
  readonly rpc: Connection;
  private readonly tables = new Map<string, AddressLookupTableAccount>();
  /** Addresses that exist only here and must never be copied over. */
  readonly local = new Set<string>();
  lastSimulation: {
    err: string | null;
    logs: string[];
    unitsConsumed: number;
  } | null = null;

  constructor(url: string) {
    this.rpc = new Connection(url, "confirmed");
  }

  async lookupTable(address: PublicKey) {
    const known = this.tables.get(address.toBase58());
    if (known) return { value: known };
    const { value } = await this.rpc.getAddressLookupTable(address);
    if (value) {
      this.tables.set(address.toBase58(), value);
      await this.hydrate([address]);
    }
    return { value };
  }

  keysOf(tx: VersionedTransaction): PublicKey[] {
    const tables = tx.message.addressTableLookups.map(
      (l) => this.tables.get(l.accountKey.toBase58())!,
    );
    const keys = tx.message.getAccountKeys({
      addressLookupTableAccounts: tables,
    });
    return [
      ...keys.staticAccountKeys,
      ...(keys.accountKeysFromLookups?.writable ?? []),
      ...(keys.accountKeysFromLookups?.readonly ?? []),
    ];
  }

  /**
   * Copies in the accounts `keys` names that are missing locally. With
   * `refresh`, mainnet's accounts already copied are read again too, so a
   * transaction runs against one moment of mainnet: proprietary venues refuse
   * an oracle that is many slots older than the clock.
   */
  async hydrate(keys: PublicKey[], { refresh = false } = {}) {
    const missing = keys.filter((k) => {
      if (this.local.has(k.toBase58())) return false;
      const known = this.svm.getAccount(k);
      return !known || (refresh && !known.executable);
    });
    for (let i = 0; i < missing.length; i += 100) {
      const chunk = missing.slice(i, i + 100);
      const { context, value } =
        await this.rpc.getMultipleAccountsInfoAndContext(chunk);
      for (const [j, info] of value.entries()) {
        if (!info) continue;
        const address = chunk[j]!;
        const owner = info.owner.toBase58();
        if (info.executable && owner === UPGRADEABLE_LOADER) {
          const programData = await this.rpc.getAccountInfo(
            new PublicKey(info.data.subarray(4, 36)),
          );
          this.addProgram(
            address,
            programData!.data.subarray(PROGRAM_DATA_HEADER),
          );
        } else if (info.executable && owner === LOADER_V2) {
          this.addProgram(address, info.data);
        } else if (!info.executable) {
          this.svm.setAccount(address, {
            lamports: info.lamports,
            data: info.data,
            owner: info.owner,
            executable: false,
            rentEpoch: 0,
          });
        }
      }
      await this.followClock(context.slot);
    }
  }

  private addProgram(address: PublicKey, elf: Uint8Array) {
    try {
      this.svm.addProgram(address, elf);
    } catch (err) {
      throw new Error(
        `cannot load program ${address.toBase58()} (${elf.length} bytes, e_flags ${Buffer.from(elf).readUInt32LE(48)}): ${String(err)}`,
      );
    }
  }

  private async followClock(slot: number) {
    const clock = this.svm.getClock();
    if (clock.slot >= BigInt(slot)) return;
    clock.slot = BigInt(slot);
    clock.unixTimestamp = BigInt(
      (await this.rpc.getBlockTime(slot).catch(() => null)) ??
        Math.floor(Date.now() / 1000),
    );
    this.svm.setClock(clock);
  }

  async simulate(tx: VersionedTransaction) {
    await this.hydrate(this.keysOf(tx), { refresh: true });
    this.svm.withSigverify(false);
    try {
      const result = this.svm.simulateTransaction(tx);
      const failed = result instanceof FailedTransactionMetadata;
      const meta = result.meta();
      this.lastSimulation = {
        err: failed ? String(result.err()) : null,
        logs: meta.logs(),
        unitsConsumed: Number(meta.computeUnitsConsumed()),
      };
      return this.lastSimulation;
    } finally {
      this.svm.withSigverify(true);
    }
  }

  /** The Connection surface the backend's swap chain reads through. */
  connection() {
    return {
      getAddressLookupTable: (address: PublicKey) => this.lookupTable(address),
      getMultipleAccountsInfo: async (addresses: PublicKey[]) =>
        addresses.map((a) => this.svm.getAccount(a)),
      getAccountInfo: async (address: PublicKey) =>
        this.svm.getAccount(address) ?? this.rpc.getAccountInfo(address),
      getRecentPrioritizationFees: (config: unknown) =>
        this.rpc.getRecentPrioritizationFees(config as never),
      getLatestBlockhash: async () => ({
        blockhash: this.svm.latestBlockhash(),
        lastValidBlockHeight: 0,
      }),
      simulateTransaction: async (tx: VersionedTransaction) => ({
        value: await this.simulate(tx),
      }),
    } as unknown as Connection;
  }
}

interface Outcome {
  symbol: string;
  ok: boolean;
  instructions: string[];
  venues: string;
  bytes?: number;
  units?: number;
  attempts: string[];
  error?: string;
  /** The venues every quote was restricted to, when proving one venue. */
  dexes?: string;
}

const outcomes: Outcome[] = [];

function tokenBalance(svm: LiteSVM, address: PublicKey): bigint {
  const account = svm.getAccount(address);
  return account ? Buffer.from(account.data).readBigUInt64LE(64) : 0n;
}

function tokenAccount(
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
    lamports: 2_039_280,
    data,
    owner: TOKEN_PROGRAM_ID,
    executable: false,
    rentEpoch: 0,
  });
}

function execute(
  chain: MainnetBackedSvm,
  tx: VersionedTransaction,
): { units: number; logs: string } {
  const result = chain.svm.sendTransaction(tx);
  chain.svm.expireBlockhash();
  if (result instanceof FailedTransactionMetadata) {
    throw new Error(
      `${String(result.err())}\n${result.meta().logs().join("\n")}`,
    );
  }
  const meta = result;
  return {
    units: Number(meta.computeUnitsConsumed()),
    logs: meta.logs().join("\n"),
  };
}

async function usdPrice(mint: string): Promise<number> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(
      `https://lite-api.jup.ag/price/v3?ids=${mint}`,
    ).catch(() => null);
    const body = (await response?.json().catch(() => null)) as Record<
      string,
      { usdPrice: number } | undefined
    > | null;
    const price = body?.[mint]?.usdPrice;
    if (price) return price;
    if (attempt === 4) throw new Error(`no USD price for ${mint}`);
    await new Promise((resolve) => setTimeout(resolve, 1_500 * attempt));
  }
}

/**
 * Restricts every quote the adapter asks for to `dexes`, so a payment is made
 * through one venue on purpose rather than whenever Jupiter happens to pick it.
 */
function restrictQuotes(adapter: JupiterSwapAdapter, dexes: string) {
  const patched = adapter as unknown as {
    request: (path: string, init?: RequestInit) => Promise<unknown>;
  };
  const request = patched.request.bind(adapter);
  patched.request = (path, init) =>
    request(
      path.startsWith("/quote?")
        ? `${path}&dexes=${encodeURIComponent(dexes)}`
        : path,
      init,
    );
}

async function payWith(
  symbol: string,
  mint: string,
  outcome: Outcome,
  dexes?: string,
): Promise<void> {
  outcome.instructions = [];
  outcome.attempts = [];
  const chain = new MainnetBackedSvm(RPC!);
  const { svm } = chain;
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
  const feePayer = Keypair.generate();
  const guard = Keypair.generate();
  const settlementOwner = Keypair.generate();
  const merchant = Keypair.generate();
  svm.airdrop(feePayer.publicKey, BigInt(10 * LAMPORTS_PER_SOL));
  svm.airdrop(primary.publicKey, BigInt(LAMPORTS_PER_SOL));
  svm.airdrop(programConfig.treasury, BigInt(LAMPORTS_PER_SOL));
  for (const key of [primary, approval, guard, settlementOwner, merchant]) {
    chain.local.add(key.publicKey.toBase58());
  }
  chain.local.add(feePayer.publicKey.toBase58());

  const settingsSeed = BigInt(programConfig.smartAccountIndex.toString()) + 1n;
  const addresses = deriveAccountAddresses(settingsSeed);
  const usdc = new PublicKey(USDC);
  const input = new PublicKey(mint);
  const vaultInput = associatedTokenAddress(
    addresses.vault,
    input,
    TOKEN_PROGRAM_ID,
  );
  const vaultUsdc = associatedTokenAddress(
    addresses.vault,
    usdc,
    TOKEN_PROGRAM_ID,
  );
  const pool = associatedTokenAddress(
    settlementOwner.publicKey,
    usdc,
    TOKEN_PROGRAM_ID,
  );
  const merchantUsdc = associatedTokenAddress(
    merchant.publicKey,
    usdc,
    TOKEN_PROGRAM_ID,
  );
  for (const address of [
    addresses.settings,
    addresses.vault,
    vaultInput,
    vaultUsdc,
    pool,
    merchantUsdc,
  ]) {
    chain.local.add(address.toBase58());
  }

  const config = configOf({
    CHECKOUT_SWAP_ENABLED: true,
    CHECKOUT_GUARD_SECRET_KEY: base58.decode(guard.secretKey),
    CHECKOUT_SETTLEMENT_OWNER_SECRET_KEY: base58.decode(
      settlementOwner.secretKey,
    ),
    EXPO_PUBLIC_USDC_MINT_ADDRESS: USDC,
    JUPITER_SWAP_API_URL:
      process.env.JUPITER_SWAP_API_URL ?? "https://lite-api.jup.ag/swap/v1",
    JUPITER_API_KEY: process.env.JUPITER_API_KEY,
    HELIUS_RPC_URL: RPC,
    SOLANA_MIN_COMPUTE_UNIT_PRICE: 50_000,
    SOLANA_MAX_COMPUTE_UNIT_PRICE: 1_000_000,
  });
  const authority = {
    address: feePayer.publicKey.toBase58(),
    sent: [] as { units: number; logs: string }[],
    async signTransaction(wire: string) {
      const tx = VersionedTransaction.deserialize(Buffer.from(wire, "base64"));
      tx.sign([feePayer]);
      return Buffer.from(tx.serialize()).toString("base64");
    },
    async signAndSend(wire: string) {
      const tx = VersionedTransaction.deserialize(
        Buffer.from(await this.signTransaction(wire), "base64"),
      );
      await chain.hydrate(chain.keysOf(tx), { refresh: true });
      this.sent.push(execute(chain, tx));
      return base58.decode(tx.signatures[0]!);
    },
  };

  const compileLocal = (ixs: TransactionInstruction[], signers: Keypair[]) => {
    const tx = new VersionedTransaction(
      new TransactionMessage({
        payerKey: feePayer.publicKey,
        recentBlockhash: svm.latestBlockhash(),
        instructions: ixs,
      }).compileToV0Message(),
    );
    tx.sign([feePayer, ...signers]);
    return tx;
  };

  // Account creation, then signup provisioning exactly as the backend splits
  // it once the checkout policy is on: write the change, then propose,
  // approve and execute it.
  const { buildCreateAccount } = await import("../src/index.js");
  const { instruction: create } = buildCreateAccount({
    signers: [
      { role: "primary", address: primary.publicKey },
      { role: "approval", address: approval.publicKey },
      { role: "recovery", address: Keypair.generate().publicKey },
    ],
    creator: primary.publicKey,
    treasury: programConfig.treasury,
    settingsSeed,
    timeLockSeconds: 0,
  });
  execute(chain, compileLocal([create], [primary]));

  const row = {
    userId: "dryrun",
    settingsSeed,
    settingsAddress: addresses.settings.toBase58(),
    vaultAddress: addresses.vault.toBase58(),
    primarySigner: primary.publicKey.toBase58(),
    approvalSigner: approval.publicKey.toBase58(),
    approvalSubOrgId: "dryrun",
  };
  const provisioning = {
    config,
    chain: { rentPayer: feePayer.publicKey.toBase58() },
  };
  const provisionStep = (
    ProvisioningService.prototype as unknown as {
      build: (
        this: unknown,
        account: typeof row,
        step: string,
        index: bigint,
        opts: { afterWrite: boolean },
      ) => TransactionInstruction[];
    }
  ).build;
  // Run both signup packets through the same priority-fee and wire-size
  // decisions as production before signing them locally.
  const signupChain = new Web3ProvisioningChain(config, authority);
  (signupChain as unknown as { rpc: Connection }).rpc = chain.connection();
  for (const step of ["write", "provision"] as const) {
    const instructions = provisionStep.call(provisioning, row, step, 1n, {
      afterWrite: step === "provision",
    });
    const { unsignedTxBase64 } = await signupChain.compile({ instructions });
    const tx = VersionedTransaction.deserialize(
      Buffer.from(unsignedTxBase64, "base64"),
    );
    tx.sign(
      step === "write" ? [feePayer, primary] : [feePayer, primary, approval],
    );
    execute(chain, tx);
  }

  // The shopper holds twice what the order needs.
  await chain.hydrate([input, usdc]);
  const mintAccount = svm.getAccount(input)!;
  expect(mintAccount.owner.toBase58()).toBe(TOKEN_PROGRAM_ID.toBase58());
  const decimals = Buffer.from(mintAccount.data)[44]!;
  const price = await usdPrice(mint);
  const needed = BigInt(
    Math.ceil(((ORDER_USD * (1 + PRICE_BUFFER)) / price) * 10 ** decimals),
  );
  const holding = needed * 2n;
  tokenAccount(svm, vaultInput, input, addresses.vault, holding);

  const adapter = new JupiterSwapAdapter(config);
  if (dexes) restrictQuotes(adapter, dexes);
  const quote = adapter.quote.bind(adapter);
  const route = adapter.route.bind(adapter);
  let lastPrice: SwapPrice | null = null;
  adapter.quote = async (params) => {
    const priced = await quote(params);
    outcome.attempts.push(
      `quote in=${priced.amountInRaw} out=${priced.amountOutRaw} direct=${!!params.directOnly}` +
        ` excluded=${params.excludeVenues?.join(",") || "-"} venues=${priced.venues.join(">")}`,
    );
    lastPrice = priced;
    return priced;
  };
  adapter.route = async (priced, vault) => {
    const built = await route(priced, vault);
    const kind = Buffer.from(built.instruction.data.subarray(0, 8)).toString(
      "hex",
    );
    outcome.instructions.push(ROUTE_INSTRUCTIONS[kind] ?? `unknown:${kind}`);
    return built;
  };

  const swapChain = new Web3SwapChain(config, authority);
  (swapChain as unknown as { rpc: Connection }).rpc = chain.connection();
  const compile = swapChain.compile.bind(swapChain);
  swapChain.compile = async (params) => {
    try {
      return await compile(params);
    } catch (err) {
      const last = chain.lastSimulation;
      outcome.attempts.push(
        `compile refused: ${err instanceof Error ? err.message : String(err)}` +
          (last?.err
            ? ` sim=${last.err} ${last.logs.slice(-3).join(" | ")}`
            : "") +
          ` draftBytes=${draftSize(params)}`,
      );
      throw err;
    }
  };
  const draft = swapChain.draft.bind(swapChain);
  swapChain.draft = (params) => {
    try {
      return draft(params);
    } catch (err) {
      outcome.attempts.push(
        `draft refused: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw err;
    }
  };
  const draftSize = (params: Parameters<typeof compile>[0]) => {
    try {
      return Buffer.from(draft(params), "base64").length;
    } catch {
      return "over 1232";
    }
  };
  const guardSigner = new CheckoutGuardSigner(config);
  const service = new CheckoutSwapService(
    config,
    { findByUserId: async () => row } as never,
    adapter,
    swapChain,
    guardSigner,
  );

  const option: RankedOption = {
    mint,
    label: symbol,
    symbol,
    iconUrl: null,
    verdict: "payable",
    reason: null,
    amountDisplay: null,
    holdingDisplay: null,
    holdingUsd: null,
    decimals,
    holdingRaw: holding,
    amountNeededRaw: needed,
    usdPrice: price,
  };

  const built = await service.build({
    reference: "dryrun",
    consumerId: "dryrun",
    usdcSettlementRaw: ORDER_RAW.toString(),
    option,
  });
  outcome.venues = (lastPrice as SwapPrice | null)?.venues.join(" > ") ?? "";
  const wire = Buffer.from(built.unsignedTxBase64, "base64");
  outcome.bytes = wire.length;
  expect(wire.length).toBeLessThanOrEqual(MAX_TRANSACTION_BYTES);
  expect(BigInt(built.payWith.amountRaw)).toBeLessThanOrEqual(holding);

  // The passkey signs first, as the popup does; the guard and the fee payer
  // then complete it through the backend's submit.
  const unsigned = VersionedTransaction.deserialize(wire);
  await chain.hydrate(chain.keysOf(unsigned));
  const watched = chain.keysOf(unsigned);
  const before = new Map(watched.map((k) => [k.toBase58(), svm.getAccount(k)]));
  const lamportsBefore = (k: PublicKey) => svm.getAccount(k)?.lamports ?? 0;
  const parties = [primary, approval, guard, settlementOwner].map(
    (k) => [k.publicKey, lamportsBefore(k.publicKey)] as const,
  );
  const vaultLamports = lamportsBefore(addresses.vault);
  const feePayerBefore = lamportsBefore(feePayer.publicKey);
  const inputBefore = tokenBalance(svm, vaultInput);

  unsigned.sign([primary]);
  const settlement = new CheckoutSwapSettlement(
    null as never,
    config,
    {
      getRecentBlockhash: async () => ({
        blockhash: svm.latestBlockhash(),
        lastValidBlockHeight: 0,
      }),
    } as never,
    authority,
    guardSigner,
  );
  settlement.onModuleInit();
  await settlement.submit(
    Buffer.from(unsigned.serialize()).toString("base64"),
    built.messageBase64,
  );
  outcome.units = authority.sent.at(-1)!.units;

  // USDC for the order is in the pool, and only the order's.
  expect(tokenBalance(svm, pool)).toBe(ORDER_RAW);
  // The input left the vault, exactly what was quoted and shown.
  const spent = inputBefore - tokenBalance(svm, vaultInput);
  expect(spent).toBe(BigInt(built.payWith.amountRaw));
  // Whatever the swap paid above the order stays in the vault's USDC.
  expect(tokenBalance(svm, vaultUsdc)).toBeGreaterThanOrEqual(0n);
  // No SOL left the Account or any signer; the fee payer paid only fees and
  // the rent of the two accounts it opened.
  expect(lamportsBefore(addresses.vault)).toBe(vaultLamports);
  for (const [key, lamports] of parties) {
    expect(lamportsBefore(key)).toBe(lamports);
  }
  const opened = [vaultUsdc, pool].filter((k) => !before.get(k.toBase58()));
  const rent = opened.reduce((sum, k) => sum + lamportsBefore(k), 0);
  const feePayerSpent = feePayerBefore - lamportsBefore(feePayer.publicKey);
  expect(feePayerSpent - rent).toBeGreaterThan(0);
  expect(feePayerSpent - rent).toBeLessThan(0.01 * LAMPORTS_PER_SOL);
  // Every other account that changed is one the route itself named, and
  // none of them is a token account belonging to the Account or to Prydd.
  const routeKeys = new Set(
    unsigned.message.compiledInstructions.flatMap((ix) =>
      ix.accountKeyIndexes.map((i) => watched[i]!.toBase58()),
    ),
  );
  const ours = new Set(
    [
      addresses.vault,
      settlementOwner.publicKey,
      primary.publicKey,
      guard.publicKey,
    ].map((k) => k.toBase58()),
  );
  const expectedChanges = new Set(
    [feePayer.publicKey, vaultInput, vaultUsdc, pool].map((k) => k.toBase58()),
  );
  for (const key of watched) {
    const was = before.get(key.toBase58());
    const now = svm.getAccount(key);
    const changed =
      (was?.lamports ?? 0) !== (now?.lamports ?? 0) ||
      Buffer.compare(
        Buffer.from(was?.data ?? []),
        Buffer.from(now?.data ?? []),
      ) !== 0;
    if (!changed || expectedChanges.has(key.toBase58())) continue;
    expect(routeKeys.has(key.toBase58()), key.toBase58()).toBe(true);
    if (now?.owner.equals(TOKEN_PROGRAM_ID) && now.data.length >= 64) {
      const tokenOwner = new PublicKey(Buffer.from(now.data).subarray(32, 64));
      expect(ours.has(tokenOwner.toBase58()), key.toBase58()).toBe(false);
    }
  }

  // Prydd pays the order on from the pool to the merchant.
  execute(
    chain,
    compileLocal(
      [
        (
          await import("@solana/spl-token")
        ).createAssociatedTokenAccountIdempotentInstruction(
          feePayer.publicKey,
          merchantUsdc,
          merchant.publicKey,
          usdc,
        ),
      ],
      [],
    ),
  );
  const forward = await (
    settlement as unknown as {
      buildForward(
        intentId: string,
        amount: string,
        destination: string,
      ): Promise<{ signedTxBase64: string }>;
    }
  ).buildForward("dryrun", ORDER_RAW.toString(), merchantUsdc.toBase58());
  execute(
    chain,
    VersionedTransaction.deserialize(
      Buffer.from(forward.signedTxBase64, "base64"),
    ),
  );
  expect(tokenBalance(svm, merchantUsdc)).toBe(ORDER_RAW);
  expect(tokenBalance(svm, pool)).toBe(0n);

  outcome.ok = true;
}

/**
 * Venues proved one at a time. Some only quote SOL against USDC, so each is
 * paired with a common pool that takes the held token to SOL first.
 */
const VENUES = (process.env.DRYRUN_VENUES ?? "Hadron,Scorch,BisonFi,Deriverse")
  .split(",")
  .filter(Boolean);
const FIRST_HOPS = ["", "Whirlpool", "Meteora DLMM", "Raydium CLMM", "Raydium"];

async function pay(
  outcome: Outcome,
  symbol: string,
  mint: string,
  dexes?: string,
): Promise<void> {
  try {
    await payWith(symbol, mint, outcome, dexes);
  } catch (err) {
    outcome.error = (err instanceof Error ? err.message : String(err)).slice(
      0,
      4000,
    );
    throw err;
  }
}

/** Every held token and pool pairing Jupiter will route through `venue`. */
async function* routesThrough(
  venue: string,
): AsyncGenerator<{ symbol: string; mint: string; dexes: string }> {
  const adapter = new JupiterSwapAdapter(
    configOf({
      JUPITER_SWAP_API_URL:
        process.env.JUPITER_SWAP_API_URL ?? "https://lite-api.jup.ag/swap/v1",
      JUPITER_API_KEY: process.env.JUPITER_API_KEY,
    }),
  );
  for (const { symbol, mint } of TOKENS) {
    const price = await usdPrice(mint);
    const decimals = DECIMALS[symbol]!;
    const amount = BigInt(Math.ceil((ORDER_USD / price) * 10 ** decimals));
    for (const hop of FIRST_HOPS) {
      const dexes = hop ? `${venue},${hop}` : venue;
      const restricted = Object.create(adapter) as JupiterSwapAdapter;
      restrictQuotes(restricted, dexes);
      const quoted = await restricted
        .quote({
          inputMint: mint,
          outputMint: USDC,
          amountInRaw: amount.toString(),
          slippageBps: 100,
        })
        .catch(() => null);
      if (quoted?.venues.includes(venue)) yield { symbol, mint, dexes };
    }
  }
}

describe.skipIf(!ENABLED)(
  "paying a merchant from a held token, on live mainnet state",
  () => {
    afterAll(() => {
      if (process.env.DRYRUN_REPORT) {
        writeFileSync(
          process.env.DRYRUN_REPORT,
          JSON.stringify(outcomes, null, 2),
        );
      }
    });

    const fresh = (symbol: string): Outcome => {
      const outcome: Outcome = {
        symbol,
        ok: false,
        instructions: [],
        venues: "",
        attempts: [],
      };
      outcomes.push(outcome);
      return outcome;
    };

    for (const { symbol, mint } of TOKENS) {
      it(`pays from ${symbol}`, async () => {
        const outcome = fresh(symbol);
        await pay(outcome, symbol, mint);
        expect(outcome.instructions.at(-1)).toBe("shared_accounts_route");
      }, 180_000);
    }

    for (const venue of VENUES) {
      // Jupiter may quote a route through the venue that the backend then
      // routes around, as it must when the route will not fit in one
      // transaction, so each pairing is tried until one pays through it.
      it(`pays through ${venue}`, async (ctx) => {
        let offered = false;
        for await (const found of routesThrough(venue)) {
          offered = true;
          const outcome = fresh(found.symbol);
          outcome.dexes = found.dexes;
          try {
            await pay(outcome, found.symbol, found.mint, found.dexes);
          } catch (err) {
            // Only a payment the backend declined to build moves on; one that
            // was built and then failed to execute is the failure to report.
            if (
              err instanceof CheckoutSwapUnavailableError ||
              err instanceof NoSwapRouteError
            ) {
              continue;
            }
            throw err;
          }
          expect(outcome.instructions.at(-1)).toBe("shared_accounts_route");
          if (outcome.venues.split(" > ").includes(venue)) return;
        }
        if (!offered) {
          ctx.skip(`Jupiter offers no route into USDC through ${venue}`);
          return;
        }
        expect.fail(`every route through ${venue} was routed around`);
      }, 600_000);
    }
  },
);
