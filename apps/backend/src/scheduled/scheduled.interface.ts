import type { TransactionInstruction } from '@solana/web3.js';

export const SCHEDULED_CHAIN = Symbol('ScheduledChain');

export interface OpenedNonce {
  address: string;
  /** What a transaction pinned to it uses as its blockhash. */
  value: string;
}

export type SendOutcome =
  | { kind: 'sent'; signature: string }
  /** Refused in simulation, so nothing was broadcast and the nonce did not move. */
  | { kind: 'refused'; reason: 'insufficient_balance' | 'refused' };

/**
 * The chain work behind a scheduled payment, all of it paid for and signed by
 * the fee payer alone. Nothing here can move a Consumer's money: the Spend
 * itself is signed on the phone.
 */
export interface ScheduledChain {
  readonly feePayer: string;

  /**
   * Opens nonce accounts held by the fee payer, rent paid by it. They stay the
   * fee payer's until the Consumer has signed the runs pinned to them, so one
   * that is never signed can still be closed for its rent.
   */
  openNonces(count: number): Promise<OpenedNonce[]>;

  /** Hands the nonces to the Consumer's primary signer, who can then cancel alone. */
  handOver(nonces: string[], primarySigner: string): Promise<void>;

  /**
   * Compiles a Spend pinned to a nonce: advance first, the Spend with a
   * priority fee, then the nonce handed back to the fee payer.
   */
  compileOnNonce(params: {
    instructions: TransactionInstruction[];
    nonce: OpenedNonce;
    primarySigner: string;
  }): Promise<{ unsignedTxBase64: string; messageBase64: string }>;

  /**
   * A transaction for the primary signer that closes a nonce it holds into
   * the fee payer. Null when the nonce is gone or the fee payer holds it.
   */
  prepareClose(
    nonce: string,
    primarySigner: string,
  ): Promise<{ unsignedTxBase64: string; messageBase64: string } | null>;

  /**
   * Closes a nonce the fee payer holds. False when it is not the fee payer's
   * (yet) or is already gone.
   */
  reclaim(nonce: string): Promise<boolean>;

  /** Adds the fee payer's signature, simulates, and only then broadcasts. */
  send(signedTxBase64: string): Promise<SendOutcome>;

  /** Opens the fee payer's token account for a mint the fee is paid in. */
  ensureFeeAccount(mint: string): Promise<void>;
}
