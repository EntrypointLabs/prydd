import { withKeystoreQuiet } from "./keystoreQuiet";
import { stamp } from "./stamper";
import { ApprovalSignerRefusedError } from "./turnkeySign";
import { SIGN_PROMPT, type SignPrompt } from "./index";

/**
 * Adds or removes another phone's hardware key on the Consumer's Turnkey user,
 * stamped by this phone's own key (ADR 0045). The backend cannot do either:
 * it only reads the result back.
 */

const BASE = "https://api.turnkey.com/public/v1/submit";

async function submit(
  path: string,
  body: Record<string, unknown>,
  prompt: SignPrompt
): Promise<void> {
  const payload = JSON.stringify({ ...body, timestampMs: String(Date.now()) });
  const { stampHeaderName, stampHeaderValue } = await withKeystoreQuiet(() =>
    stamp(payload, prompt)
  );
  const response = await fetch(`${BASE}/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      [stampHeaderName]: stampHeaderValue,
    },
    body: payload,
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new ApprovalSignerRefusedError(
      String(detail?.message ?? response.status)
    );
  }
}

export function addPhoneKey(params: {
  organizationId: string;
  turnkeyUserId: string;
  hardwarePublicKey: string;
}): Promise<void> {
  return submit(
    "create_api_keys",
    {
      type: "ACTIVITY_TYPE_CREATE_API_KEYS_V2",
      organizationId: params.organizationId,
      parameters: {
        userId: params.turnkeyUserId,
        apiKeys: [
          {
            apiKeyName: `device-hardware-key-${params.hardwarePublicKey.slice(0, 12)}`,
            publicKey: params.hardwarePublicKey,
            curveType: "API_KEY_CURVE_P256",
          },
        ],
      },
    },
    SIGN_PROMPT.addPhone
  );
}

export function removePhoneKey(params: {
  organizationId: string;
  turnkeyUserId: string;
  apiKeyId: string;
}): Promise<void> {
  return submit(
    "delete_api_keys",
    {
      type: "ACTIVITY_TYPE_DELETE_API_KEYS",
      organizationId: params.organizationId,
      parameters: {
        userId: params.turnkeyUserId,
        apiKeyIds: [params.apiKeyId],
      },
    },
    SIGN_PROMPT.removePhone
  );
}
