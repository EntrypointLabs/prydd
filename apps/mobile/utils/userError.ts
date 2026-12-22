import { ApiError, apiErrorCode } from "@/utils/apiClient";
import {
  MISMATCH_MESSAGE,
  TransactionMismatchError,
} from "@/utils/verifyTransaction";
import { ApprovalSignerRefusedError } from "@/modules/hardware-key/src/turnkeySign";

export const UNREACHABLE =
  "We couldn't reach Prydd. Check your connection and try again.";
export const SOMETHING_WRONG = "Something went wrong. Try again.";

/**
 * What the Consumer reads for the backend's typed refusals. The server's own
 * message is written for logs ("finish or reject it first"), and every
 * ApiError's message is the same "BackendClient: Request failed", so neither
 * is ever shown.
 */
const BY_CODE: Record<string, string> = {
  RECOVERY_CHANGE_IN_FLIGHT:
    "Another key change is already on its way. Finish or cancel it first.",
  DUPLICATE_RECOVERY_CHANNEL: "That's already one of your Recovery Keys.",
  RECOVERY_SIGNER_LIMIT:
    "You already have 3 Recovery Keys. Remove one to add another.",
  LAST_RECOVERY_SIGNER:
    "This is your last Recovery Key. Add another before removing it.",
  CONTACT_RECOVERY_SIGNER:
    "This key is tied to your contact email. Change the email instead.",
  CONTACT_EMAIL_TAKEN: "That email is already used by another Prydd account.",
  RECOVERY_GRANT_EXPIRED: "That took too long. Start adding the key again.",
  UNKNOWN_RECOVERY_SIGNER:
    "That key has changed since you opened this page. Go back and look again.",
  INVALID_RECOVERY_CODE: "That code isn't right. Check it and try again.",
  NO_RECOVERY_CHALLENGE: "That code has expired. Send a new one.",
  CHALLENGE_ATTEMPTS_EXHAUSTED: "Too many tries. Send a new code.",
  TOO_MANY_RECOVERY_CODES:
    "Too many codes sent. Wait a few minutes and try again.",
  RECOVERY_RELEASE_FROZEN: "This is on hold. Contact support to continue.",
  SPENDING_LIMIT_CHANGE_REFUSED:
    "Another change to your Account is waiting. This can start once it lands.",
  SWAP_ACCESS_REFUSED:
    "Another change to your Account is waiting. This can start once it lands.",
  OTHER_ASSETS_REFUSED:
    "Another change to your Account is waiting. This can start once it lands.",
  ENTRY_SESSION_FORBIDDEN: "Sign in with your passkey to do this.",
};

/**
 * A sentence the Consumer can act on, for any error a screen catches.
 *
 * Raw messages never pass through: ours are written for logs and the
 * libraries' are written for developers.
 */
export function userMessage(err: unknown, fallback = SOMETHING_WRONG): string {
  if (err instanceof TransactionMismatchError) return MISMATCH_MESSAGE;
  if (err instanceof ApprovalSignerRefusedError) return err.message;

  const code = apiErrorCode(err);
  if (code && BY_CODE[code]) return BY_CODE[code];

  if (err instanceof ApiError) {
    if (err.status === 429)
      return "Too many tries. Wait a minute and try again.";
    if (err.status === 0 || err.status >= 500) return UNREACHABLE;
    return fallback;
  }

  const message = err instanceof Error ? err.message : String(err);
  if (/network|timed? ?out|timeout|failed to fetch|offline/i.test(message)) {
    return UNREACHABLE;
  }
  return fallback;
}
