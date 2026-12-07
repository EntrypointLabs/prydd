/*
 * LiteSVM in the shapes the rest of this package speaks: web3.js keys,
 * accounts and transactions.
 *
 * LiteSVM moved its Node API to @solana/kit at 1.0, and only 1.x runs
 * programs built for SBPF v3, which some live Jupiter venues are. Everything
 * else in these suites builds with web3.js, so the translation lives here
 * once instead of at every call.
 */
import {
  PublicKey,
  Transaction,
  type AccountInfo,
  type VersionedTransaction,
} from "@solana/web3.js";
import {
  FailedTransactionMetadata,
  LiteSVM as KitLiteSVM,
  type Clock,
  Rent,
  type SimulatedTransactionInfo,
  type SlotHash,
  type TransactionMetadata,
} from "litesvm";

export {
  FailedTransactionMetadata,
  Rent,
  type Clock,
  type SimulatedTransactionInfo,
  type TransactionMetadata,
} from "litesvm";

type KitAddress = Parameters<KitLiteSVM["getBalance"]>[0];
type KitLamports = Parameters<KitLiteSVM["airdrop"]>[1];
type KitAccount = Parameters<KitLiteSVM["setAccount"]>[0];
type KitTransaction = Parameters<KitLiteSVM["sendTransaction"]>[0];
type SlotHashInput = Parameters<KitLiteSVM["setSlotHashes"]>[0];

export type AccountInfoBytes = AccountInfo<Uint8Array>;

const kitAddress = (key: PublicKey) => key.toBase58() as KitAddress;

/**
 * The wire transaction as the kit encoder expects it: the message, and one
 * signature per required signer in the message's own order.
 *
 * A missing signature goes through as zeros, as it does on the wire, rather
 * than as the empty slot kit uses, which kit refuses before LiteSVM sees the
 * transaction. Suites that send an under-signed transaction expect the
 * runtime's refusal, as LiteSVM 0.x gave it.
 */
function kitTransaction(
  tx: Transaction | VersionedTransaction,
): KitTransaction {
  const signatures: Record<string, Uint8Array> = {};
  let messageBytes: Uint8Array;
  if (tx instanceof Transaction) {
    messageBytes = tx.serializeMessage();
    for (const { publicKey, signature } of tx.signatures) {
      signatures[publicKey.toBase58()] = signature
        ? Uint8Array.from(signature)
        : new Uint8Array(64);
    }
  } else {
    messageBytes = tx.message.serialize();
    const signers = tx.message.staticAccountKeys.slice(
      0,
      tx.message.header.numRequiredSignatures,
    );
    signers.forEach((key, i) => {
      signatures[key.toBase58()] = tx.signatures[i] ?? new Uint8Array(64);
    });
  }
  return { messageBytes, signatures } as unknown as KitTransaction;
}

export class LiteSVM {
  private readonly kit = new KitLiteSVM();
  private sigverify = true;

  withSigverify(sigverify: boolean): this {
    this.kit.withSigverify(sigverify);
    this.sigverify = sigverify;
    return this;
  }

  minimumBalanceForRentExemption(dataLen: bigint): bigint {
    return this.kit.minimumBalanceForRentExemption(dataLen);
  }

  getAccount(address: PublicKey): AccountInfoBytes | null {
    const account = this.kit.getAccount(kitAddress(address));
    if (!account.exists) return null;
    return {
      executable: account.executable,
      owner: new PublicKey(account.programAddress),
      lamports: Number(account.lamports),
      data: account.data,
      rentEpoch: 0,
    };
  }

  setAccount(address: PublicKey, account: AccountInfoBytes): void {
    this.kit.setAccount({
      address: kitAddress(address),
      programAddress: kitAddress(account.owner),
      lamports: BigInt(account.lamports),
      executable: account.executable,
      data: Uint8Array.from(account.data),
      space: BigInt(account.data.length),
    } as unknown as KitAccount);
  }

  getBalance(address: PublicKey): bigint | null {
    const balance = this.kit.getBalance(kitAddress(address));
    return balance === null ? null : BigInt(balance);
  }

  latestBlockhash(): string {
    return this.kit.latestBlockhash();
  }

  airdrop(
    address: PublicKey,
    lamports: bigint,
  ): TransactionMetadata | FailedTransactionMetadata | null {
    return this.kit.airdrop(kitAddress(address), lamports as KitLamports);
  }

  addProgramFromFile(programId: PublicKey, path: string): void {
    this.kit.addProgramFromFile(kitAddress(programId), path);
  }

  addProgram(programId: PublicKey, programBytes: Uint8Array): void {
    this.kit.addProgram(kitAddress(programId), programBytes);
  }

  sendTransaction(
    tx: Transaction | VersionedTransaction,
  ): TransactionMetadata | FailedTransactionMetadata {
    return this.kit.sendTransaction(this.encode(tx));
  }

  simulateTransaction(
    tx: Transaction | VersionedTransaction,
  ): FailedTransactionMetadata | SimulatedTransactionInfo {
    return this.kit.simulateTransaction(this.encode(tx));
  }

  /** A legacy transaction is still checked the way web3.js would send it. */
  private encode(tx: Transaction | VersionedTransaction): KitTransaction {
    if (tx instanceof Transaction) {
      tx.serialize({
        requireAllSignatures: true,
        verifySignatures: this.sigverify,
      });
    }
    return kitTransaction(tx);
  }

  expireBlockhash(): void {
    this.kit.expireBlockhash();
  }

  warpToSlot(slot: bigint): void {
    this.kit.warpToSlot(slot);
  }

  getClock(): Clock {
    return this.kit.getClock();
  }

  setClock(clock: Clock): void {
    this.kit.setClock(clock);
  }

  setRent(rent: Rent): void {
    this.kit.setRent(rent);
  }

  /**
   * Rent as it was before mainnet cut it (SIMD-0437), when a token account
   * held the TOKEN_ACCOUNT_RENT_LAMPORTS that swaps and Earn refund for one.
   * Mainnet now asks 1,488,440 lamports for a token account, so a refund of
   * that constant overpays the sponsor by the difference; suites that check
   * the vault's lamports to the unit run against the old rate until that
   * constant is revisited.
   */
  withLegacyRent(): this {
    this.kit.setRent(new Rent(6960n, 1, 50));
    return this;
  }

  getSlotHashes(): SlotHash[] {
    return this.kit.getSlotHashes();
  }

  setSlotHashes(hashes: SlotHashInput): void {
    this.kit.setSlotHashes(hashes);
  }
}
