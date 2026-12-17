import { apiErrorCode } from "@/utils/apiClient";

/** Retries a request that never got an answer; a typed refusal is final. */
export async function withRetry<T>(
  run: () => Promise<T>,
  attempts = 3
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      if (apiErrorCode(err) !== null || attempt >= attempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, attempt * 1_000));
    }
  }
}
