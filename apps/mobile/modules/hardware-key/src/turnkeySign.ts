import { checkedPacket } from "@prydd/smart-account";
import { Buffer } from "buffer";
import type { SignPrompt } from "./index";
import { withKeystoreQuiet } from "./keystoreQuiet";
import { stamp, stampMany } from "./stamper";

/**
 * Adds the approval signer's signature (S2) to a Solana transaction.
 *
 * The device talks to Turnkey directly. The backend deliberately never holds
 * anything that can produce this signature: it already holds the recovery
 * signer, and a backend that could also sign as S2 would hold two of the three
 * signers, which is the threshold.
 *
 * This has to run BEFORE the primary signs. `SIGN_TRANSACTION_V2` is specified
 * as unsigned payload in, signed transaction out; nothing promises it keeps a
 * signature already sitting on the input, and Turnkey exposes `addSignature`
 * precisely because this activity is not additive. `addSignature` is not the
 * way out either: it skips the Policy Engine, which is the only thing making S2
 * an approval rather than a rubber stamp. So Turnkey signs the clean payload,
 * its policy evaluates what it was actually asked to approve, and the primary
 * fills its own slot afterwards.
 */

const ENDPOINT = "https://api.turnkey.com/public/v1/submit/sign_transaction";

export interface TurnkeySignParams {
  /** The Consumer's Turnkey sub-organization. */
  organizationId: string;
  /** S2's Solana address, which is what Turnkey signs with. */
  signWith: string;
  /** The transaction, hex, with every signature slot still empty. */
  unsignedTransaction: string;
  /** What the biometric prompt says. See SIGN_PROMPT. */
  prompt: SignPrompt;
}

/**
 * The device key's signing service said no. Its own wording, which can be
 * about quotas and billing, is for error reports, not the Consumer: the
 * message is what they read, and `detail` is what was actually said.
 */
export class ApprovalSignerRefusedError extends Error {
  readonly detail: string;

  constructor(detail: string) {
    super(
      "Your device key could not confirm this right now. Nothing has moved. Try again later."
    );
    this.name = "ApprovalSignerRefusedError";
    this.detail = detail;
  }
}

function requestBody(
  organizationId: string,
  signWith: string,
  unsignedTransaction: string
): string {
  checkedPacket(Buffer.from(unsignedTransaction, "hex"));
  return JSON.stringify({
    type: "ACTIVITY_TYPE_SIGN_TRANSACTION_V2",
    timestampMs: String(Date.now()),
    organizationId,
    parameters: {
      signWith,
      unsignedTransaction,
      type: "TRANSACTION_TYPE_SOLANA",
    },
  });
}

async function submit(
  body: string,
  {
    stampHeaderName,
    stampHeaderValue,
  }: { stampHeaderName: string; stampHeaderValue: string }
): Promise<string> {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      [stampHeaderName]: stampHeaderValue,
    },
    body,
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApprovalSignerRefusedError(
      String(payload?.message ?? response.status)
    );
  }
  const signed =
    payload?.activity?.result?.signTransactionResult?.signedTransaction;
  if (typeof signed !== "string" || signed.length === 0) {
    throw new Error(
      `Approval signer returned no signature (status ${
        payload?.activity?.status ?? "unknown"
      })`
    );
  }
  return signed;
}

/**
 * The approval signer's signature on several transactions, behind one
 * biometric. Turnkey signs one transaction per request, so every request is
 * stamped up front under the one prompt and then sent in turn; each still goes
 * through the Policy Engine on its own.
 */
export async function signManyWithApprovalSigner({
  organizationId,
  signWith,
  unsignedTransactions,
  prompt,
}: Omit<TurnkeySignParams, "unsignedTransaction"> & {
  unsignedTransactions: string[];
}): Promise<string[]> {
  const bodies = unsignedTransactions.map((tx) =>
    requestBody(organizationId, signWith, tx)
  );
  const stamps = await withKeystoreQuiet(() => stampMany(bodies, prompt));
  const signed: string[] = [];
  for (let i = 0; i < bodies.length; i++) {
    signed.push(await submit(bodies[i], stamps[i]));
  }
  return signed;
}

export async function signWithApprovalSigner({
  organizationId,
  signWith,
  unsignedTransaction,
  prompt,
}: TurnkeySignParams): Promise<string> {
  const body = requestBody(organizationId, signWith, unsignedTransaction);

  // Stamped over the exact bytes sent. Serialising twice would risk a
  // different key order and a stamp that does not match the body.
  //
  // Quiet, because the stamp is where the fingerprint is asked for, and the
  // Keystore operation waiting on it can be evicted by the app's own polling.
  const stamped = await withKeystoreQuiet(() => stamp(body, prompt));

  // A pending activity means Turnkey wants another approval, which for this
  // sub-org shape should never happen; `submit` fails rather than returning the
  // unsigned transaction to be rejected on chain.
  return submit(body, stamped);
}
