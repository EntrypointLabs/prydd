import { Buffer } from "buffer";
import {
  NONCE_ACCOUNT_LENGTH,
  NonceAccount,
  PublicKey,
  SystemProgram,
  SYSVAR_RECENT_BLOCKHASHES_PUBKEY,
  SYSVAR_RENT_PUBKEY,
  TransactionInstruction,
} from "@solana/web3.js";

/**
 * Durable nonces, for a Spend approved now and broadcast on a later date.
 *
 * A Spend signed against a recent blockhash dies within about a minute. Signed
 * against a nonce account's stored value instead, it stays valid until that
 * value is advanced, which only the nonce's authority can do. The transaction
 * still carries both of the Account's signatures, so holding it lets Prydd
 * broadcast exactly the payment the Consumer approved and nothing else.
 *
 * The primary signer is the nonce authority while the payment waits, so the
 * Consumer can void it alone by advancing the nonce or closing the account.
 *
 * Two facts about the System program shape the lifecycle:
 *
 * - Only the authority can withdraw a nonce account's lamports, so rent the fee
 *   payer put in cannot come back to it while the primary signer holds the
 *   nonce. The Spend therefore ends by handing the nonce to the fee payer.
 * - A nonce cannot be emptied in the transaction that advanced it (the runtime
 *   refuses with NonceBlockhashNotExpired), so the rent comes back in a later
 *   transaction the fee payer signs on its own.
 */

export const NONCE_ACCOUNT_SPACE = NONCE_ACCOUNT_LENGTH;

const SYSTEM_ADVANCE_NONCE = 4;
const SYSTEM_WITHDRAW_NONCE = 5;
const SYSTEM_AUTHORIZE_NONCE = 7;

/**
 * Creates and initialises a nonce account. The payer and the new account both
 * sign; the account's own key is thrown away afterwards, as nothing ever needs
 * it again.
 */
export function buildCreateNonceAccount({
  payer,
  nonce,
  authority,
  lamports,
}: {
  payer: PublicKey;
  nonce: PublicKey;
  authority: PublicKey;
  /** At least the rent-exempt minimum for {@link NONCE_ACCOUNT_SPACE}. */
  lamports: number;
}): TransactionInstruction[] {
  return SystemProgram.createNonceAccount({
    fromPubkey: payer,
    noncePubkey: nonce,
    authorizedPubkey: authority,
    lamports,
  }).instructions;
}

/** Must be the first instruction of a transaction that uses the nonce. */
export function buildAdvanceNonce({
  nonce,
  authority,
}: {
  nonce: PublicKey;
  authority: PublicKey;
}): TransactionInstruction {
  return SystemProgram.nonceAdvance({
    noncePubkey: nonce,
    authorizedPubkey: authority,
  });
}

export function buildAuthorizeNonce({
  nonce,
  authority,
  newAuthority,
}: {
  nonce: PublicKey;
  authority: PublicKey;
  newAuthority: PublicKey;
}): TransactionInstruction {
  return SystemProgram.nonceAuthorize({
    noncePubkey: nonce,
    authorizedPubkey: authority,
    newAuthorizedPubkey: newAuthority,
  });
}

/**
 * Empties a nonce account into `to`, which closes it. Closing is also how a
 * waiting payment is cancelled: a transaction pinned to a nonce that no longer
 * exists can never land.
 */
export function buildCloseNonce({
  nonce,
  authority,
  to,
  lamports,
}: {
  nonce: PublicKey;
  authority: PublicKey;
  to: PublicKey;
  /** The account's whole balance. */
  lamports: number;
}): TransactionInstruction {
  return SystemProgram.nonceWithdraw({
    noncePubkey: nonce,
    authorizedPubkey: authority,
    toPubkey: to,
    lamports,
  });
}

/**
 * The instructions of a Spend that waits on a nonce: advance it, run the Spend,
 * then give the used nonce to the fee payer so it can take its rent back.
 *
 * `inner` is everything the Spend needs, priority fee and account opening
 * included; the advance has to come before all of it.
 */
export function wrapWithNonce({
  nonce,
  authority,
  reclaimer,
  inner,
}: {
  nonce: PublicKey;
  /** The Account's primary signer. */
  authority: PublicKey;
  /** The fee payer, which recovers the rent once the Spend has run. */
  reclaimer: PublicKey;
  inner: readonly TransactionInstruction[];
}): TransactionInstruction[] {
  return [
    buildAdvanceNonce({ nonce, authority }),
    ...inner,
    buildAuthorizeNonce({ nonce, authority, newAuthority: reclaimer }),
  ];
}

export interface NonceState {
  /** What a transaction pinned to this nonce uses as its blockhash. */
  value: string;
  authority: PublicKey;
}

/** Null when the account is not an initialised nonce. */
export function readNonce(data: Uint8Array): NonceState | null {
  if (data.length !== NONCE_ACCOUNT_SPACE) return null;
  // Version (u32), then State (u32): 1 is Initialized.
  if (Buffer.from(data).readUInt32LE(4) !== 1) return null;
  const account = NonceAccount.fromAccountData(Buffer.from(data));
  return { value: account.nonce, authority: account.authorizedPubkey };
}

/** A System instruction on a nonce, as the phone reads it before signing. */
export type NonceInstruction =
  | { kind: "advance"; nonce: PublicKey; authority: PublicKey }
  | {
      kind: "authorize";
      nonce: PublicKey;
      authority: PublicKey;
      newAuthority: PublicKey;
    }
  | {
      kind: "withdraw";
      nonce: PublicKey;
      authority: PublicKey;
      to: PublicKey;
      lamports: bigint;
    };

/** Null for any System instruction that is not one of the three above. */
export function decodeNonceInstruction(
  accounts: readonly PublicKey[],
  data: Uint8Array,
): NonceInstruction | null {
  const bytes = Buffer.from(data);
  if (bytes.length < 4) return null;
  const tag = bytes.readUInt32LE(0);

  if (tag === SYSTEM_ADVANCE_NONCE && bytes.length === 4) {
    const [nonce, sysvar, authority] = accounts;
    if (!nonce || !authority || accounts.length !== 3) return null;
    if (!sysvar?.equals(SYSVAR_RECENT_BLOCKHASHES_PUBKEY)) return null;
    return { kind: "advance", nonce, authority };
  }
  if (tag === SYSTEM_AUTHORIZE_NONCE && bytes.length === 36) {
    const [nonce, authority] = accounts;
    if (!nonce || !authority || accounts.length !== 2) return null;
    return {
      kind: "authorize",
      nonce,
      authority,
      newAuthority: new PublicKey(bytes.subarray(4, 36)),
    };
  }
  if (tag === SYSTEM_WITHDRAW_NONCE && bytes.length === 12) {
    const [nonce, to, sysvar, rent, authority] = accounts;
    if (!nonce || !to || !authority || accounts.length !== 5) return null;
    if (!sysvar?.equals(SYSVAR_RECENT_BLOCKHASHES_PUBKEY)) return null;
    if (!rent?.equals(SYSVAR_RENT_PUBKEY)) return null;
    return {
      kind: "withdraw",
      nonce,
      authority,
      to,
      lamports: bytes.readBigUInt64LE(4),
    };
  }
  return null;
}

/** The scheduling fee, in basis points of each payment. */
export const SCHEDULED_FEE_BPS = 50n;

/**
 * What a scheduled payment pays Prydd, on top of the amount: 0.5%, capped.
 *
 * The cap is in the token's own units, converted from dollars by the caller at
 * the price it quotes, because only the caller knows the token's price. The
 * phone checks against the uncapped 0.5% alone, which a fee can never exceed.
 */
export function scheduledTransferFee(
  amountRaw: bigint,
  capRaw: bigint,
): bigint {
  const fee = (amountRaw * SCHEDULED_FEE_BPS) / 10_000n;
  return fee < capRaw ? fee : capRaw;
}

/** The most a scheduled payment of this amount may pay in fees. */
export function maxScheduledTransferFee(amountRaw: bigint): bigint {
  return (amountRaw * SCHEDULED_FEE_BPS) / 10_000n;
}
