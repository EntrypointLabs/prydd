import { encodePacket } from '../solana/transaction-packet';
import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransferCheckedInstruction } from '@solana/spl-token';
import { getBase58Decoder, getBase58Encoder } from '@solana/kit';
import {
  Connection,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import { eq } from 'drizzle-orm';
import {
  serializePacket,
  readTransaction,
  TOKEN_PROGRAM_ID,
  associatedTokenAddress,
} from '@prydd/smart-account';

import { DbService } from '../db/db.service';
import { checkoutSwapForwards } from '../db/schema';
import { SOLANA_RPC, type SolanaRpc } from '../solana/solana-rpc.interface';
import { CheckoutGuardSigner } from './checkout-guard.signer';
import {
  SETTLEMENT_AUTHORITY_SIGNER,
  type SettlementAuthoritySigner,
} from './settlement-authority.interface';
import { SettlementMessageMismatchError } from './settlement.errors';

const USDC_DECIMALS = 6;
const CONFIRM_POLLS = 20;
const CONFIRM_POLL_MS = 500;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The pool-to-Merchant leg has not confirmed yet. The Payment stays settling
 * and the sweep reruns the leg, which rebroadcasts or rebuilds it.
 */
export class CheckoutForwardPendingError extends Error {
  readonly code = 'CHECKOUT_FORWARD_PENDING';
  constructor(message: string) {
    super(message);
    this.name = 'CheckoutForwardPendingError';
  }
}

/**
 * The Prydd half of a Payment made from a held token.
 *
 * At settle, the guard and the fee payer complete the transaction the shopper
 * signed. Once it confirms, the order's USDC is in Prydd's pool, and this
 * pays it on from the pool to the Merchant's settlement endpoint.
 */
const MEMO_PROGRAM_ID = new PublicKey(
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
);

@Injectable()
export class CheckoutSwapSettlement implements OnModuleInit {
  private readonly logger = new Logger(CheckoutSwapSettlement.name);
  private owner: Keypair | null = null;
  private rpc: Connection | null = null;

  constructor(
    private readonly db: DbService,
    private readonly config: ConfigService,
    @Inject(SOLANA_RPC) private readonly solana: SolanaRpc,
    @Inject(SETTLEMENT_AUTHORITY_SIGNER)
    private readonly authority: SettlementAuthoritySigner,
    private readonly guard: CheckoutGuardSigner,
  ) {}

  onModuleInit(): void {
    // Keyed on the secret, not on the feature switch: switching off new swaps
    // must not strand a Payment already in the pool short of its Merchant.
    const secret = this.config.get<string>(
      'CHECKOUT_SETTLEMENT_OWNER_SECRET_KEY',
    );
    if (!secret) return;
    this.owner = Keypair.fromSecretKey(
      Uint8Array.from(getBase58Encoder().encode(secret)),
    );
    this.rpc = new Connection(
      this.config.getOrThrow<string>('HELIUS_RPC_URL'),
      'confirmed',
    );
  }

  get guardAddress(): string | null {
    return this.guard.address;
  }

  /**
   * Adds the guard's signature, then the fee payer's, and broadcasts.
   *
   * The shopper's own signatures have to be there already: the guard is only
   * the second key, and a transaction missing the first would fail on chain
   * at the fee payer's expense.
   */
  async submit(
    signedTxBase64: string,
    pinnedMessageBase64: string,
  ): Promise<string> {
    const tx = readTransaction(Buffer.from(signedTxBase64, 'base64'));
    const guard = this.guard.address;
    const feePayer = this.authority.address;
    const keys = tx.message.staticAccountKeys;
    for (let i = 0; i < tx.message.header.numRequiredSignatures; i++) {
      const key = keys[i].toBase58();
      if (key === guard || key === feePayer) continue;
      if (tx.signatures[i].every((byte) => byte === 0)) {
        throw new SettlementMessageMismatchError(
          'the Payment is missing the Consumer signature',
        );
      }
    }
    const guarded = this.guard.signPinned(signedTxBase64, pinnedMessageBase64);
    return this.authority.signAndSend(guarded);
  }

  /**
   * Pays the order's USDC from the pool to the Merchant, once per Payment.
   *
   * Signed and recorded before it is broadcast. A rerun first asks the chain
   * about the recorded signature: confirmed is done, still inside its
   * blockhash is sent again as the same bytes, and only a transaction whose
   * failure is confirmed or that can no longer land is replaced. Returns the
   * confirmed signature.
   */
  async forward(
    intentId: string,
    amountRaw: string,
    destination: string,
  ): Promise<string> {
    return this.db.withAdvisoryLock(`checkout-forward:${intentId}`, () =>
      this.forwardLocked(intentId, amountRaw, destination),
    );
  }

  private async forwardLocked(
    intentId: string,
    amountRaw: string,
    destination: string,
  ): Promise<string> {
    let [record] = await this.db.client
      .select()
      .from(checkoutSwapForwards)
      .where(eq(checkoutSwapForwards.intentId, intentId))
      .limit(1);
    if (record?.confirmedAt && record.signature) return record.signature;
    if (!record) {
      [record] = await this.db.client
        .insert(checkoutSwapForwards)
        .values({ intentId, amountRaw, destination })
        .onConflictDoNothing({ target: checkoutSwapForwards.intentId })
        .returning();
      record ??= (
        await this.db.client
          .select()
          .from(checkoutSwapForwards)
          .where(eq(checkoutSwapForwards.intentId, intentId))
          .limit(1)
      )[0];
    }
    // What was recorded first is what is paid, even if the Merchant's
    // endpoint changed since: a transfer already in flight went there.
    const target = {
      amountRaw: record.amountRaw,
      destination: record.destination,
    };

    if (record.signature && record.signedTxBase64) {
      // Height before status, so a transfer landing in its last valid block
      // is not read as unseen and then as expired.
      const height = await this.blockHeight();
      const status = await this.landedStatus(record.signature);
      if (isConfirmed(status) && !status?.err) {
        return this.markConfirmed(intentId, record.signature);
      }
      // Seen but not yet confirmed is still landing, even with an error: the
      // fork that failed it may be dropped and the same bytes succeed on the
      // one that survives. Unseen is only given up on once its blockhash can
      // no longer be accepted.
      const canStillLand =
        status === null
          ? record.lastValidBlockHeight !== null &&
            height <= record.lastValidBlockHeight
          : !isConfirmed(status);
      if (canStillLand) {
        await this.broadcast(record.signedTxBase64, intentId);
        return this.awaitForward(intentId, record.signature);
      }
    }

    const built = await this.buildForward(
      intentId,
      target.amountRaw,
      target.destination,
    );
    await this.db.client
      .update(checkoutSwapForwards)
      .set({
        signature: built.signature,
        signedTxBase64: built.signedTxBase64,
        lastValidBlockHeight: built.lastValidBlockHeight,
        updatedAt: new Date(),
      })
      .where(eq(checkoutSwapForwards.intentId, intentId));
    await this.broadcast(built.signedTxBase64, intentId);
    this.logger.log(
      `checkout_swap.forward intent_id=${intentId} signature=${built.signature} destination=${target.destination}`,
    );
    return this.awaitForward(intentId, built.signature);
  }

  private async buildForward(
    intentId: string,
    amountRaw: string,
    destination: string,
  ): Promise<{
    signature: string;
    signedTxBase64: string;
    lastValidBlockHeight: number;
  }> {
    const owner = this.ownerKeypair();
    if (!this.authority.signTransaction) {
      throw new Error('the settlement authority cannot sign without sending');
    }
    const usdc = new PublicKey(
      this.config.getOrThrow<string>('EXPO_PUBLIC_USDC_MINT_ADDRESS'),
    );
    const { blockhash, lastValidBlockHeight } =
      await this.solana.getRecentBlockhash();
    const message = new TransactionMessage({
      payerKey: new PublicKey(this.authority.address),
      recentBlockhash: blockhash,
      instructions: [
        createTransferCheckedInstruction(
          associatedTokenAddress(owner.publicKey, usdc, TOKEN_PROGRAM_ID),
          usdc,
          new PublicKey(destination),
          owner.publicKey,
          BigInt(amountRaw),
          USDC_DECIMALS,
        ),
        // Names the Payment, so two same-sized forwards to one merchant under
        // one blockhash are still different transactions with different
        // signatures.
        new TransactionInstruction({
          programId: MEMO_PROGRAM_ID,
          keys: [],
          data: Buffer.from(intentId, 'utf8'),
        }),
      ],
    }).compileToV0Message();
    const tx = new VersionedTransaction(message);
    serializePacket(tx);
    tx.sign([owner]);
    const signedTxBase64 = await this.authority.signTransaction(
      encodePacket(tx, 'checkout-settlement'),
    );
    const signed = readTransaction(Buffer.from(signedTxBase64, 'base64'));
    return {
      signature: getBase58Decoder().decode(signed.signatures[0]),
      signedTxBase64,
      lastValidBlockHeight,
    };
  }

  /** A send that errors may still have reached a leader; the poll decides. */
  private async broadcast(signedTxBase64: string, intentId: string) {
    try {
      await this.solana.sendRawTransaction(signedTxBase64);
    } catch (err) {
      this.logger.warn(
        `checkout_swap.forward_send_failed intent_id=${intentId} reason=${(err as Error).message}`,
      );
    }
  }

  private async awaitForward(
    intentId: string,
    signature: string,
  ): Promise<string> {
    for (let poll = 0; poll < CONFIRM_POLLS; poll++) {
      const [status] = await this.solana.getSignatureStatuses([signature]);
      if (status?.err && isConfirmed(status)) {
        throw new CheckoutForwardPendingError(
          `forward ${signature} failed on chain: ${JSON.stringify(status.err)}`,
        );
      }
      if (isConfirmed(status)) return this.markConfirmed(intentId, signature);
      await sleep(CONFIRM_POLL_MS);
    }
    throw new CheckoutForwardPendingError(
      `forward ${signature} for intent ${intentId} is not confirmed yet`,
    );
  }

  private async markConfirmed(
    intentId: string,
    signature: string,
  ): Promise<string> {
    await this.db.client
      .update(checkoutSwapForwards)
      .set({ confirmedAt: new Date(), updatedAt: new Date() })
      .where(eq(checkoutSwapForwards.intentId, intentId));
    return signature;
  }

  /**
   * Searched across history, not just the recent status cache: a rerun after
   * downtime must still see a transfer that landed, or it would pay twice.
   */
  private async landedStatus(
    signature: string,
  ): Promise<{ confirmationStatus: string | null; err: unknown } | null> {
    if (!this.rpc) throw new Error('the settlement pool key is not configured');
    const { value } = await this.rpc.getSignatureStatuses([signature], {
      searchTransactionHistory: true,
    });
    const status = value[0];
    return status
      ? {
          confirmationStatus: status.confirmationStatus ?? null,
          err: status.err,
        }
      : null;
  }

  private async blockHeight(): Promise<number> {
    if (!this.rpc) throw new Error('the settlement pool key is not configured');
    return this.rpc.getBlockHeight('confirmed');
  }

  private ownerKeypair(): Keypair {
    if (!this.owner)
      throw new Error('the settlement pool key is not configured');
    return this.owner;
  }
}

function isConfirmed(
  status: { confirmationStatus: string | null } | undefined | null,
): boolean {
  return (
    status?.confirmationStatus === 'confirmed' ||
    status?.confirmationStatus === 'finalized'
  );
}
