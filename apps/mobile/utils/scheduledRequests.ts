import { apiErrorStatus } from "@/utils/apiClient";

const WAIT_MS = 1_000;

/** Whether the backend heard the request and said no. */
function isRefusal(error: unknown): boolean {
  const status = apiErrorStatus(error);
  return status !== null && status >= 400 && status < 500;
}

/**
 * Sends a request the backend answers the same way however often it is made,
 * until it answers. "unconfirmed" means it may have arrived all the same.
 */
export async function sendUntilAnswered(
  send: () => Promise<unknown>,
  { attempts = 3, waitMs = WAIT_MS } = {}
): Promise<{ status: "done" | "refused" | "unconfirmed"; error?: unknown }> {
  let error: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise((next) => setTimeout(next, waitMs));
    try {
      await send();
      return { status: "done" };
    } catch (caught) {
      error = caught;
      if (isRefusal(caught)) return { status: "refused", error };
    }
  }
  return { status: "unconfirmed", error };
}
