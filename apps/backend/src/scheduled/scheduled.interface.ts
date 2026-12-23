import type { TransactionInstruction } from '@solana/web3.js';

export const SCHEDULED_CHAIN = Symbol('ScheduledChain');

export interface OpenedNonce {
  address: string;
  /** What a transaction pinned to it uses as its blockhash. */
  value: string;
}

export type BroadcastResult =
  /** Handed to the network. Only {@link ScheduledChain.outcome} says it landed. */
  | { kind: 'broadcast' }
  /** Refused in simulation, so nothing was broadcast this time. */
  | { kind: 'refused'; reason: 'insufficient_balance' | 'refused' };

export interface CompletedRun {
  /** Carries every signature, the fee payer's included. */
  signedTxBase64: string;
  signature: string;
}

export type RunOutcome =
  | 'landed'
  /** Seen, but not yet beyond being dropped with its fork. */
  | 'landing'
  /** Not seen, and its nonce has not moved, so it can still land. */
  | 'unlanded'
  /** Moved no money and never can: it failed on chain, or its nonce is spent or closed. */
  | 'dead';

export type ReclaimResult =
  | 'reclaimed'
  /** No such account, so there is no rent left in it. */
  | 'gone'
  /** Someone other than the fee payer holds it. */
  | 'held';

export interface HandOverResult {
  held: string[];
  /** Neither the fee payer's nor the primary signer's. */
  lost: string[];
}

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
   *
   * `record` gets the addresses before any SOL moves, so rent is never left in
   * an account nobody wrote down.
   */
  openNonces(
    count: number,
    record: (addresses: string[]) => Promise<void>,
  ): Promise<OpenedNonce[]>;

  /** Those of the nonces a new run can be pinned to, with their present value. */
  usableNonces(nonces: string[], primarySigner: string): Promise<OpenedNonce[]>;

  /**
   * Hands the nonces to the Consumer's primary signer, who can then cancel
   * alone. Safe to repeat: one already handed over is left as it is, and one
   * in neither list was not reached and can be tried again.
   */
  handOver(nonces: string[], primarySigner: string): Promise<HandOverResult>;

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

  /** Closes a nonce if the fee payer holds it, and waits for that to confirm. */
  reclaim(nonce: string): Promise<ReclaimResult>;

  /** Adds the fee payer's signature, unless it is already there. */
  complete(signedTxBase64: string): Promise<CompletedRun>;

  /** Whether broadcasting it now would have the fee payer open a token account. */
  opensTokenAccount(txBase64: string): Promise<boolean>;

  /** Simulates, and only then broadcasts. */
  broadcast(completeTxBase64: string): Promise<BroadcastResult>;

  /** What the chain made of a run that was broadcast. */
  outcome(run: {
    signedTxBase64: string;
    signature: string;
    nonce: string;
  }): Promise<RunOutcome>;

  /** Broadcasts a close the primary signer signed. True once it confirms. */
  close(signedTxBase64: string): Promise<boolean>;

  /** Opens the fee payer's token account for a mint the fee is paid in. */
  ensureFeeAccount(mint: string): Promise<void>;
}
