import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Device from "expo-device";

import { useAccount } from "@/hooks/useAccount";
import { devicePlatform, hardwareKey } from "@/modules/hardware-key/src";
import {
  addPhoneKey,
  removePhoneKey,
} from "@/modules/hardware-key/src/turnkeyKeys";
import {
  apiClient,
  apiErrorCode,
  type DeviceView,
  type SignerKeys,
} from "@/utils/apiClient";
import { SEED_DEMO } from "@/utils/devSeed";
import { demoPhones } from "@/utils/devSeedPhones";

export const PHONES_KEY = ["devices"] as const;
export const LINK_REQUESTS_KEY = ["devices", "link-requests"] as const;
const THIS_PHONE_KEY = ["devices", "this-key"] as const;

/** The name this phone shows to the Consumer's other phones. */
export function thisPhoneName(): string {
  const model =
    Device.modelName ??
    (devicePlatform() === "ios" ? "iPhone" : "Android phone");
  const maker = Device.manufacturer ?? "";
  return /solana/i.test(maker) && !/solana/i.test(model)
    ? `Solana ${model}`
    : model;
}

/** This phone's hardware key for the signed-in Consumer, if it has one. */
export function useThisPhoneKey() {
  return useQuery({
    queryKey: THIS_PHONE_KEY,
    queryFn: () =>
      SEED_DEMO ? demoPhones.thisKey() : hardwareKey.getPublicKey(),
    staleTime: Infinity,
  });
}

/** The phones that can approve for the Account. */
export function usePhones() {
  const { data: account } = useAccount();
  return useQuery({
    queryKey: [...PHONES_KEY, account?.address ?? null],
    queryFn: () => apiClient.listDevices(),
    enabled: !!account,
  });
}

/** Requests from other phones waiting on this one. Polled while Home is open. */
export function useLinkRequests() {
  const { data: account } = useAccount();
  const { data: myKey } = useThisPhoneKey();
  return useQuery({
    queryKey: [...LINK_REQUESTS_KEY, account?.address ?? null],
    queryFn: async () => {
      const requests = await apiClient.listLinkRequests();
      // A phone is told about its own request too; it is not its to approve.
      return requests.filter((r) => r.hardwarePublicKey !== myKey);
    },
    enabled: !!account && myKey !== undefined,
    refetchInterval: 15_000,
  });
}

/** Refusals that mean the request is over, so the key it added must go. */
const CLOSED = new Set(["REQUEST_CLOSED", "REQUEST_NOT_FOUND"]);

/**
 * The key is added on Turnkey first and the server told second. If telling
 * the server fails for good, a key the Account cannot see would stay able to
 * sign, so a closed request takes its key back off.
 */
export function useApproveLink() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (request: { id: string; hardwarePublicKey: string }) => {
      const signer = await apiClient.getSignerKeys();
      let added = false;
      // A retry after the stamp landed but the confirm did not.
      if (
        !SEED_DEMO &&
        !signer.keys.some((k) => k.publicKey === request.hardwarePublicKey)
      ) {
        await addPhoneKey({
          organizationId: signer.organizationId,
          turnkeyUserId: signer.turnkeyUserId,
          hardwarePublicKey: request.hardwarePublicKey,
        });
        added = true;
      }
      try {
        await withRetry(() =>
          apiClient.approveLinkRequest(request.id, {
            deviceName: thisPhoneName(),
            platform: devicePlatform(),
          })
        );
      } catch (err) {
        // A confirm whose answer was lost may have landed; its retry then
        // reads as closed. Only a request that really ended loses its key.
        const status = await apiClient
          .getLinkRequestStatus(request.id)
          .catch(() => null);
        if (status === "approved") return;
        const ended =
          CLOSED.has(apiErrorCode(err) ?? "") ||
          status === "declined" ||
          status === "expired";
        if (added && ended) {
          await takeKeyBack(request.hardwarePublicKey);
        }
        throw err;
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: PHONES_KEY });
      void queryClient.invalidateQueries({ queryKey: LINK_REQUESTS_KEY });
    },
  });
}

/**
 * Declining also takes back a key an earlier approval left on Turnkey without
 * recording, so a request that ended badly leaves nothing behind.
 */
export function useDeclineLink() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (request: { id: string; hardwarePublicKey: string }) => {
      if (!SEED_DEMO) {
        const [signer, phones] = await Promise.all([
          apiClient.getSignerKeys(),
          apiClient.listDevices(),
        ]);
        const onTurnkey = signer.keys.some(
          (k) => k.publicKey === request.hardwarePublicKey
        );
        const recorded = phones.some(
          (p) => p.hardwarePublicKey === request.hardwarePublicKey
        );
        if (onTurnkey && !recorded) {
          await takeKeyBack(request.hardwarePublicKey, signer);
        }
      }
      await apiClient.declineLinkRequest(request.id);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: LINK_REQUESTS_KEY });
    },
  });
}

/**
 * Only another phone, and only while this phone's own key stays on the
 * Account, so a removal can never leave it with no key at all.
 */
export function useRemovePhone() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (phone: DeviceView) => {
      const myKey = SEED_DEMO
        ? await demoPhones.thisKey()
        : await hardwareKey.getPublicKey();
      if (!myKey || phone.hardwarePublicKey === myKey) {
        throw new Error("This phone can't remove itself");
      }
      const signer = await apiClient.getSignerKeys();
      if (!SEED_DEMO && !signer.keys.some((k) => k.publicKey === myKey)) {
        throw new Error("This phone can no longer approve for the Account");
      }
      const key = signer.keys.find(
        (k) => k.publicKey === phone.hardwarePublicKey
      );
      if (key && !SEED_DEMO) {
        await removePhoneKey({
          organizationId: signer.organizationId,
          turnkeyUserId: signer.turnkeyUserId,
          apiKeyId: key.apiKeyId,
        });
      }
      await apiClient.removeDevice(phone.id);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: PHONES_KEY });
    },
  });
}

async function takeKeyBack(
  hardwarePublicKey: string,
  known?: SignerKeys
): Promise<void> {
  const signer = known ?? (await apiClient.getSignerKeys());
  const key = signer.keys.find((k) => k.publicKey === hardwarePublicKey);
  if (!key) return;
  await removePhoneKey({
    organizationId: signer.organizationId,
    turnkeyUserId: signer.turnkeyUserId,
    apiKeyId: key.apiKeyId,
  });
}

/** Retries a request that never got an answer; a typed refusal is final. */
async function withRetry<T>(run: () => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      if (apiErrorCode(err) !== null || attempt >= attempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, attempt * 1_000));
    }
  }
}

/**
 * The new phone's side: make a hardware key, attest it, and ask. Nothing is
 * added until a phone that already approves says yes.
 */
export function useRequestLink() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      if (SEED_DEMO) {
        return apiClient.createLinkRequest({
          platform: devicePlatform(),
          attestation: "demo",
          nonce: "demo",
          deviceName: thisPhoneName(),
        });
      }
      const { nonce } = await apiClient.requestEnrolmentNonce();
      const { attestation, publicKey } = await hardwareKey.enrol(nonce);
      void queryClient.invalidateQueries({ queryKey: THIS_PHONE_KEY });
      return apiClient.createLinkRequest({
        platform: devicePlatform(),
        attestation,
        nonce,
        hardwarePublicKey: publicKey,
        deviceName: thisPhoneName(),
      });
    },
  });
}
