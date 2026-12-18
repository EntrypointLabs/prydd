import { readTransaction } from '@prydd/smart-account';
import { Injectable, Logger } from '@nestjs/common';
import { getBase58Decoder } from '@solana/kit';
import { SendTransactionError } from '@solana/web3.js';
import type { WalletAddress } from '../wallet/wallet-provider.interface';
import { HeliusAdapter } from './helius.adapter';
import { PublicMainnetAdapter } from './public-mainnet.adapter';
import {
  ConfirmedTransferEvent,
  ReplayRecent,
  SignatureStatus,
  SolanaRpc,
  TokenBalance,
} from './solana-rpc.interface';

const RESEND_EVERY_MS = 2_000;
/**
 * Outlasts a blockhash, and ends before the reconciler gives up on a transfer,
 * so nothing is still being sent once its row can be marked FAILED.
 */
const RESEND_FOR_MS = 90_000;

/**
 * FailoverSolanaRpc — composes HeliusAdapter (primary) with
 * PublicMainnetAdapter (fallback).
 *
 * Per-method policy:
 *   READ paths (getRecentBlockhash, getTokenBalances, getSolBalance,
 *   getSignatureStatuses) — try primary; on any thrown error log and
 *   fall back to the public endpoint. The fallback uses the same
 *   `Connection`-based shape so a hit returns identical data.
 *
 *   WRITE path (sendRawTransaction) — primary first. The public endpoint
 *   is used only when the primary gave no verdict (unreachable, rate
 *   limited); a transaction the primary rejected is not offered again.
 *   Once accepted, the same bytes are re-sent through both until the
 *   chain reports the signature or the blockhash has run out, because one
 *   node can accept a transaction and never get it into a block. Same
 *   bytes mean same signature, so this can never pay twice.
 *
 *   CONTROL plane (registerWebhookAddress, unregisterWebhookAddress,
 *   verifyWebhookSignature) — PRIMARY ONLY. Webhooks are a Helius
 *   feature; the public mainnet RPC has no equivalent. Double-applying
 *   a registration would create a duplicate webhook subscription and a
 *   duplicate-delivery storm, so we surface primary failures directly
 *   and let the reconciler poll be the safety net.
 *
 *   STREAM (streamConfirmedTransfers) — try primary; if the *first*
 *   page errors, fall back to the public adapter. We cannot mid-stream
 *   failover (a partially-consumed iterator carries pagination state
 *   only the originating connection knows), so the failover decision
 *   is made up-front.
 */
@Injectable()
export class FailoverSolanaRpc implements SolanaRpc {
  private readonly logger = new Logger(FailoverSolanaRpc.name);

  constructor(
    private readonly primary: HeliusAdapter,
    private readonly fallback: PublicMainnetAdapter,
  ) {}

  async getRecentBlockhash(): Promise<{
    blockhash: string;
    lastValidBlockHeight: number;
  }> {
    return this.withFallback('getRecentBlockhash', (rpc) =>
      rpc.getRecentBlockhash(),
    );
  }

  async getTokenBalances(owner: WalletAddress): Promise<TokenBalance[]> {
    return this.withFallback('getTokenBalances', (rpc) =>
      rpc.getTokenBalances(owner),
    );
  }

  async getSolBalance(address: WalletAddress): Promise<bigint> {
    return this.withFallback('getSolBalance', (rpc) =>
      rpc.getSolBalance(address),
    );
  }

  async sendRawTransaction(signedTxBase64: string): Promise<string> {
    const signature = await this.broadcast(signedTxBase64);
    void this.resendUntilLanded(signedTxBase64, signature);
    return signature;
  }

  async getSignatureStatuses(signatures: string[]): Promise<SignatureStatus[]> {
    return this.withFallback('getSignatureStatuses', (rpc) =>
      rpc.getSignatureStatuses(signatures),
    );
  }

  async accountExists(address: WalletAddress): Promise<boolean> {
    return this.withFallback('accountExists', (rpc) =>
      rpc.accountExists(address),
    );
  }

  async getMinimumBalanceForRentExemption(space: bigint): Promise<bigint> {
    return this.withFallback('getMinimumBalanceForRentExemption', (rpc) =>
      rpc.getMinimumBalanceForRentExemption(space),
    );
  }

  async getTokenAccountOwner(address: WalletAddress): Promise<string | null> {
    return this.withFallback('getTokenAccountOwner', (rpc) =>
      rpc.getTokenAccountOwner(address),
    );
  }

  async getTokenAccountBalanceRaw(
    tokenAccount: WalletAddress,
  ): Promise<string> {
    return this.withFallback('getTokenAccountBalanceRaw', (rpc) =>
      rpc.getTokenAccountBalanceRaw(tokenAccount),
    );
  }

  /**
   * Stream confirmed transfers. Attempts primary first; if the *first*
   * page errors, falls back to the public adapter and yields from
   * there. The adapters implement this as an async generator, so the
   * real RPC call (getSignaturesForAddress) only runs — and only
   * rejects — on the first `.next()`; the failover therefore hangs off
   * the first pull, not off iterator construction. Mid-stream failover
   * is NOT supported (see class doc): once the primary has yielded any
   * event, its errors propagate.
   */
  async *streamConfirmedTransfers(
    owner: WalletAddress,
    sinceSlot: bigint,
    recent?: ReplayRecent,
  ): AsyncIterable<ConfirmedTransferEvent> {
    let iterator = this.primary
      .streamConfirmedTransfers(owner, sinceSlot, recent)
      [Symbol.asyncIterator]();

    let first: IteratorResult<ConfirmedTransferEvent>;
    try {
      first = await iterator.next();
    } catch (err) {
      this.logger.warn(
        `Helius streamConfirmedTransfers failed on first page; falling back to public mainnet`,
        err,
      );
      iterator = this.fallback
        .streamConfirmedTransfers(owner, sinceSlot, recent)
        [Symbol.asyncIterator]();
      first = await iterator.next();
    }

    while (!first.done) {
      yield first.value;
      first = await iterator.next();
    }
  }

  // ── Control plane (Helius-only) ───────────────────────────────────

  registerWebhookAddress(walletAddress: WalletAddress): Promise<void> {
    return this.primary.registerWebhookAddress(walletAddress);
  }

  unregisterWebhookAddress(walletAddress: WalletAddress): Promise<void> {
    return this.primary.unregisterWebhookAddress(walletAddress);
  }

  verifyWebhookSignature(rawBody: Buffer, signature: string): void {
    return this.primary.verifyWebhookSignature(rawBody, signature);
  }

  private async broadcast(signedTxBase64: string): Promise<string> {
    try {
      return await this.primary.sendRawTransaction(signedTxBase64);
    } catch (err) {
      if (err instanceof SendTransactionError) throw err;
      this.logger.warn(
        `Helius sendRawTransaction unreachable; sending through public mainnet`,
        err,
      );
      try {
        return await this.fallback.sendRawTransaction(signedTxBase64);
      } catch (fallbackErr) {
        if (!(fallbackErr instanceof SendTransactionError)) throw err;
        // The primary did take it before the connection dropped.
        if (/already been processed/i.test(fallbackErr.message)) {
          return signatureOf(signedTxBase64);
        }
        throw fallbackErr;
      }
    }
  }

  /**
   * Nothing here is awaited between sends: an endpoint that takes seconds to
   * time out must not slow the resends through the other one.
   */
  private async resendUntilLanded(
    signedTxBase64: string,
    signature: string,
  ): Promise<void> {
    const legs = [this.primary, this.fallback];
    const startedAt = Date.now();
    let landed = false;
    const ignore = () => undefined;

    while (Date.now() - startedAt < RESEND_FOR_MS) {
      await new Promise((resolve) =>
        setTimeout(resolve, RESEND_EVERY_MS).unref(),
      );
      if (landed) {
        this.logger.log(
          `broadcast.landed signature=${signature} after_ms=${Date.now() - startedAt}`,
        );
        return;
      }
      for (const leg of legs) {
        leg.resendRawTransaction(signedTxBase64).catch(ignore);
        leg.peekSignatureStatuses([signature]).then(([status]) => {
          landed ||=
            !!status?.err ||
            status?.confirmationStatus === 'confirmed' ||
            status?.confirmationStatus === 'finalized';
        }, ignore);
      }
    }
    this.logger.warn(`broadcast.not_landed signature=${signature}`);
  }

  /**
   * Generic read-path failover: try primary, on throw log + try
   * fallback. If both fail, the fallback's error propagates so the
   * caller can map it to RPC_UNAVAILABLE (502).
   */
  private async withFallback<T>(
    method: string,
    fn: (rpc: SolanaRpc) => Promise<T>,
  ): Promise<T> {
    try {
      return await fn(this.primary);
    } catch (err) {
      this.logger.warn(
        `Helius ${method} failed; falling back to public mainnet`,
        err,
      );
      return await fn(this.fallback);
    }
  }
}

function signatureOf(signedTxBase64: string): string {
  const { signatures } = readTransaction(Buffer.from(signedTxBase64, 'base64'));
  return getBase58Decoder().decode(signatures[0]);
}
