import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import {
  Connection,
  Keypair,
  PublicKey,
  type SignatureStatus,
  type TransactionError,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import { getBase58Decoder } from '@solana/kit';
import {
  buildAuthorizeNonce,
  buildCloseNonce,
  buildCreateNonceAccount,
  NONCE_ACCOUNT_SPACE,
  readNonce,
  readTransaction,
  type NonceState,
  serializePacket,
  wrapWithNonce,
} from '@prydd/smart-account';

import {
  SETTLEMENT_AUTHORITY_SIGNER,
  type SettlementAuthoritySigner,
} from '../settlement/settlement-authority.interface';
import { withPriorityFee } from '../solana/priority-fee';
import { signatureVerdict } from '../solana/signature-verdict';
import {
  compilePricedPacket,
  encodePacket,
} from '../solana/transaction-packet';
import type {
  BroadcastResult,
  CompletedRun,
  HandOverResult,
  OpenedNonce,
  ReclaimResult,
  RunOutcome,
  ScheduledChain,
} from './scheduled.interface';

/** Each nonce adds a signature and two instructions; four fit with room. */
const NONCES_PER_TRANSACTION = 4;
/** Hand-overs are one small instruction each. */
const HAND_OVERS_PER_TRANSACTION = 10;
/** Past the life of the blockhash a close was signed on. */
const CLOSE_WAIT_MS = 60_000;
const CLOSE_POLL_MS = 1_500;

@Injectable()
export class Web3ScheduledChain implements ScheduledChain, OnModuleInit {
  private readonly logger = new Logger(Web3ScheduledChain.name);
  private rpc!: Connection;

  constructor(
    private readonly config: ConfigService,
    @Inject(SETTLEMENT_AUTHORITY_SIGNER)
    private readonly authority: SettlementAuthoritySigner,
  ) {}

  onModuleInit(): void {
    this.rpc = new Connection(
      this.config.getOrThrow<string>('HELIUS_RPC_URL'),
      'confirmed',
    );
  }

  get feePayer(): string {
    return this.authority.address;
  }

  private get payer(): PublicKey {
    return new PublicKey(this.authority.address);
  }

  async openNonces(
    count: number,
    record: (addresses: string[]) => Promise<void>,
  ): Promise<OpenedNonce[]> {
    const rent =
      await this.rpc.getMinimumBalanceForRentExemption(NONCE_ACCOUNT_SPACE);
    const keys = Array.from({ length: count }, () => Keypair.generate());
    await record(keys.map((key) => key.publicKey.toBase58()));
    const batches: Keypair[][] = [];
    for (let i = 0; i < keys.length; i += NONCES_PER_TRANSACTION) {
      batches.push(keys.slice(i, i + NONCES_PER_TRANSACTION));
    }
    await Promise.all(
      batches.map((batch) =>
        this.sendAsFeePayer(
          batch.flatMap((nonce) =>
            buildCreateNonceAccount({
              payer: this.payer,
              nonce: nonce.publicKey,
              authority: this.payer,
              lamports: rent,
            }),
          ),
          batch,
        ),
      ),
    );

    const addresses = keys.map((key) => key.publicKey.toBase58());
    const states = await this.nonceStates(addresses);
    return addresses.map((address) => {
      const state = states.get(address);
      if (!state) throw new Error(`nonce ${address} did not open`);
      return { address, value: state.value };
    });
  }

  async usableNonces(
    nonces: string[],
    primarySigner: string,
  ): Promise<OpenedNonce[]> {
    const states = await this.nonceStates(nonces);
    return nonces.flatMap((address) => {
      const state = states.get(address);
      const holder = state?.authority.toBase58();
      return state && (holder === primarySigner || holder === this.feePayer)
        ? [{ address, value: state.value }]
        : [];
    });
  }

  async handOver(
    nonces: string[],
    primarySigner: string,
  ): Promise<HandOverResult> {
    const primary = new PublicKey(primarySigner);
    const states = await this.nonceStates(nonces);
    const held: string[] = [];
    const lost: string[] = [];
    const waiting: string[] = [];
    for (const nonce of nonces) {
      const holder = states.get(nonce)?.authority;
      if (holder?.equals(primary)) held.push(nonce);
      else if (holder?.equals(this.payer)) waiting.push(nonce);
      else lost.push(nonce);
    }

    const batches: string[][] = [];
    for (let i = 0; i < waiting.length; i += HAND_OVERS_PER_TRANSACTION) {
      batches.push(waiting.slice(i, i + HAND_OVERS_PER_TRANSACTION));
    }
    const results = await Promise.allSettled(
      batches.map((batch) =>
        this.sendAsFeePayer(
          batch.map((nonce) =>
            buildAuthorizeNonce({
              nonce: new PublicKey(nonce),
              authority: this.payer,
              newAuthority: primary,
            }),
          ),
          [],
        ),
      ),
    );
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') held.push(...batches[i]);
      else
        this.logger.warn(
          `scheduled.hand_over_failed nonces=${batches[i].length}: ${String(result.reason)}`,
        );
    });
    return { held, lost };
  }

  async compileOnNonce(params: {
    instructions: TransactionInstruction[];
    nonce: OpenedNonce;
    primarySigner: string;
  }): Promise<{ unsignedTxBase64: string; messageBase64: string }> {
    // The price is fixed now, for a transaction that runs later. It is the
    // fee payer's money either way, and a price too low only risks a slow
    // landing, which a scheduled payment can absorb.
    const priced = await withPriorityFee(
      this.rpc,
      this.config,
      this.payer,
      params.instructions,
    );
    const instructions = wrapWithNonce({
      nonce: new PublicKey(params.nonce.address),
      authority: new PublicKey(params.primarySigner),
      reclaimer: this.payer,
      inner: priced,
    });
    const message = new TransactionMessage({
      payerKey: this.payer,
      recentBlockhash: params.nonce.value,
      instructions,
    }).compileToV0Message();
    return {
      unsignedTxBase64: encodePacket(
        new VersionedTransaction(message),
        'scheduled',
      ),
      messageBase64: Buffer.from(message.serialize()).toString('base64'),
    };
  }

  async prepareClose(
    nonce: string,
    primarySigner: string,
  ): Promise<{ unsignedTxBase64: string; messageBase64: string } | null> {
    const address = new PublicKey(nonce);
    const info = await this.rpc.getAccountInfo(address, 'confirmed');
    const state = info ? readNonce(info.data) : null;
    if (
      !info ||
      !state ||
      !state.authority.equals(new PublicKey(primarySigner))
    )
      return null;
    const { blockhash } = await this.rpc.getLatestBlockhash('confirmed');
    return compilePricedPacket('scheduled-cancel', this.payer, blockhash, [
      buildCloseNonce({
        nonce: address,
        authority: state.authority,
        to: this.payer,
        lamports: info.lamports,
      }),
    ]);
  }

  async reclaim(nonce: string): Promise<ReclaimResult> {
    const address = new PublicKey(nonce);
    const info = await this.rpc.getAccountInfo(address, 'confirmed');
    if (!info) return 'gone';
    if (!readNonce(info.data)?.authority.equals(this.payer)) return 'held';
    await this.sendAsFeePayer(
      [
        buildCloseNonce({
          nonce: address,
          authority: this.payer,
          to: this.payer,
          lamports: info.lamports,
        }),
      ],
      [],
    );
    return 'reclaimed';
  }

  async complete(signedTxBase64: string): Promise<CompletedRun> {
    const given = readTransaction(Buffer.from(signedTxBase64, 'base64'));
    const complete = given.signatures[0].some((byte) => byte !== 0)
      ? signedTxBase64
      : await this.authority.signTransaction!(signedTxBase64);
    const [signature] = readTransaction(
      Buffer.from(complete, 'base64'),
    ).signatures;
    return {
      signedTxBase64: complete,
      signature: getBase58Decoder().decode(signature),
    };
  }

  async broadcast(completeTxBase64: string): Promise<BroadcastResult> {
    const tx = readTransaction(Buffer.from(completeTxBase64, 'base64'));
    const simulated = await this.rpc.simulateTransaction(tx, {
      sigVerify: true,
      commitment: 'confirmed',
    });
    const { err } = simulated.value;
    if (err !== null) {
      const logs = (simulated.value.logs ?? []).join('\n');
      this.logger.warn(
        `scheduled.simulation_refused err=${JSON.stringify(err)}`,
      );
      const short = /insufficient (funds|lamports)/i.test(logs);
      if (isFeePayerShort(err, short, tx.message.compiledInstructions.length)) {
        throw new Error('the fee payer is short of SOL');
      }
      return {
        kind: 'refused',
        reason: short ? 'insufficient_balance' : 'refused',
      };
    }
    await this.rpc.sendRawTransaction(serializePacket(tx), {
      skipPreflight: true,
    });
    return { kind: 'broadcast' };
  }

  async outcome(run: {
    signedTxBase64: string;
    signature: string;
    nonce: string;
  }): Promise<RunOutcome> {
    const { value } = await this.rpc.getSignatureStatuses([run.signature], {
      searchTransactionHistory: true,
    });
    const verdict = verdictOf(value[0]);
    if (verdict === 'confirmed') return 'landed';
    if (verdict === 'failed') return 'dead';
    if (verdict === 'landing') return 'landing';

    // No node remembers it, but the nonce does: only this transaction hands it
    // to the fee payer, and a failed one still moves its value on.
    const state = (await this.nonceStates([run.nonce])).get(run.nonce);
    if (!state) return 'dead';
    if (state.authority.equals(this.payer)) return 'landed';
    const pinned = readTransaction(Buffer.from(run.signedTxBase64, 'base64'))
      .message.recentBlockhash;
    return state.value === pinned ? 'unlanded' : 'dead';
  }

  async close(signedTxBase64: string): Promise<boolean> {
    const { signedTxBase64: complete, signature } =
      await this.complete(signedTxBase64);
    await this.rpc.sendRawTransaction(
      serializePacket(readTransaction(Buffer.from(complete, 'base64'))),
    );
    const deadline = Date.now() + CLOSE_WAIT_MS;
    for (;;) {
      const { value } = await this.rpc.getSignatureStatuses([signature]);
      const verdict = verdictOf(value[0]);
      if (verdict === 'confirmed') return true;
      if (verdict === 'failed' || Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, CLOSE_POLL_MS));
    }
  }

  private async nonceStates(
    nonces: string[],
  ): Promise<Map<string, NonceState>> {
    const states = new Map<string, NonceState>();
    if (nonces.length === 0) return states;
    const infos = await this.rpc.getMultipleAccountsInfo(
      nonces.map((nonce) => new PublicKey(nonce)),
      'confirmed',
    );
    nonces.forEach((nonce, i) => {
      const info = infos[i];
      const state = info ? readNonce(info.data) : null;
      if (state) states.set(nonce, state);
    });
    return states;
  }

  async openTokenAccount(
    mint: string,
    owner: string,
    reserve: () => Promise<void>,
  ): Promise<void> {
    const mintKey = new PublicKey(mint);
    const ownerKey = new PublicKey(owner);
    const info = await this.rpc.getAccountInfo(mintKey, 'confirmed');
    if (!info) throw new Error(`mint ${mint} does not exist`);
    // Off-curve owners allowed: a recipient can be another Account's vault.
    const ata = getAssociatedTokenAddressSync(
      mintKey,
      ownerKey,
      true,
      info.owner,
    );
    if (await this.rpc.getAccountInfo(ata, 'confirmed')) return;
    await this.sendAsFeePayer(
      [
        createAssociatedTokenAccountIdempotentInstruction(
          this.payer,
          ata,
          ownerKey,
          mintKey,
          info.owner,
        ),
      ],
      [],
      async (tx) => {
        const { value } = await this.rpc.simulateTransaction(tx, {
          commitment: 'confirmed',
        });
        if (value.err) {
          throw new Error(
            `cannot open a token account: ${JSON.stringify(value.err)}`,
          );
        }
        await reserve();
      },
    );
  }

  /** Signed by the fee payer and any throwaway keys, sent, and confirmed. */
  private async sendAsFeePayer(
    instructions: TransactionInstruction[],
    extraSigners: Keypair[],
    beforeSend?: (tx: VersionedTransaction) => Promise<void>,
  ): Promise<string> {
    const { blockhash, lastValidBlockHeight } =
      await this.rpc.getLatestBlockhash('confirmed');
    const priced = await withPriorityFee(
      this.rpc,
      this.config,
      this.payer,
      instructions,
    );
    const tx = new VersionedTransaction(
      new TransactionMessage({
        payerKey: this.payer,
        recentBlockhash: blockhash,
        instructions: priced,
      }).compileToV0Message(),
    );
    if (extraSigners.length) tx.sign(extraSigners);
    await beforeSend?.(tx);
    const signature = await this.authority.signAndSend(
      Buffer.from(serializePacket(tx)).toString('base64'),
    );
    const confirmed = await this.rpc.confirmTransaction(
      { signature, blockhash, lastValidBlockHeight },
      'confirmed',
    );
    if (confirmed.value.err) {
      throw new Error(
        `fee payer transaction ${signature} failed: ${JSON.stringify(confirmed.value.err)}`,
      );
    }
    this.logger.log(`scheduled.fee_payer_tx signature=${signature}`);
    return signature;
  }
}

/**
 * Whether a refusal is the fee payer's own shortfall, which the Consumer can
 * do nothing about. Between the nonce advance and price at the front and the
 * Spend and hand-back at the end, only the fee payer opening the recipient's
 * account spends SOL.
 */
function isFeePayerShort(
  err: TransactionError | string,
  short: boolean,
  instructions: number,
): boolean {
  if (err === 'InsufficientFundsForFee' || err === 'AccountNotFound') {
    return true;
  }
  if (typeof err === 'string') return false;
  const detail = err as {
    InsufficientFundsForRent?: { account_index?: number };
    InstructionError?: [number, unknown];
  };
  if (detail.InsufficientFundsForRent?.account_index === 0) return true;
  const failedAt = detail.InstructionError?.[0];
  return (
    short &&
    failedAt !== undefined &&
    failedAt > 0 &&
    failedAt < instructions - 2
  );
}

function verdictOf(status: SignatureStatus | null) {
  return signatureVerdict(
    status
      ? {
          err: status.err,
          confirmationStatus: status.confirmationStatus ?? null,
        }
      : undefined,
  );
}
