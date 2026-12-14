import type { SignatureStatus } from './solana-rpc.interface';

/**
 * What the chain has decided about a transaction, or that it has not yet.
 *
 * An error seen only at `processed` is not a decision. The fork that failed
 * it may be dropped and the same bytes succeed on the one that survives, so
 * calling it failed could report a transaction that goes on to move money.
 */
export function signatureVerdict(
  status: Pick<SignatureStatus, 'confirmationStatus' | 'err'> | undefined,
): 'confirmed' | 'failed' | 'landing' | 'unseen' {
  if (!status?.confirmationStatus) return 'unseen';
  if (status.confirmationStatus === 'processed') return 'landing';
  return status.err ? 'failed' : 'confirmed';
}
