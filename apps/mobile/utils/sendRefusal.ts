import { apiErrorCode, apiErrorMessage } from "./apiClient";

const REFUSALS = new Set([
  "SENDS_BLOCKED",
  "SEND_RATE_LIMIT",
  "DAILY_SEND_LIMIT",
  "NEW_RECIPIENT_LIMIT",
  "TIME_LOCKED",
  "SCHEDULE_LIMIT",
  "PRICE_UNAVAILABLE",
]);

/** The backend's own sentence, when it refused to pay for a transaction. */
export function sendRefusal(err: unknown): string | null {
  const code = apiErrorCode(err);
  return code && REFUSALS.has(code) ? apiErrorMessage(err) : null;
}
