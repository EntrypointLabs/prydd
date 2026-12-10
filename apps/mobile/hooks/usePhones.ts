import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Device from "expo-device";

import { useAccount } from "@/hooks/useAccount";
import { devicePlatform, hardwareKey } from "@/modules/hardware-key/src";
import {
  addPhoneKey,
  removePhoneKey,
} from "@/modules/hardware-key/src/turnkeyKeys";
import {
  ApiError,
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

/**
 * The key is added on Turnkey first and the server told second. A confirm
 * that never arrives is settled by the server, which records any requested
 * key it finds on the signer; only a request that was declined meanwhile
 * takes its key back off.
 */
export function useApproveLink() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (request: { id: string; hardwarePublicKey: string }) => {
      const signer = await apiClient.getSignerKeys();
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
      }
      try {
        await withRetry(() =>
          apiClient.approveLinkRequest(request.id, {
            deviceName: thisPhoneName(),
            platform: devicePlatform(),
          })
        );
      } catch (err) {
        const status = await apiClient
          .getLinkRequestStatus(request.id)
          .catch(() => null);
        if (status === "approved") return;
        if (status === "declined" && !SEED_DEMO) {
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
 * The request's key comes off the signer before the decline is recorded; the
 * server refuses a decline while it is there. If the request was settled as
 * approved meanwhile, declining it removes that phone.
 */
export function useDeclineLink() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (request: { id: string; hardwarePublicKey: string }) => {
      if (!SEED_DEMO) await takeKeyBack(request.hardwarePublicKey);
      try {
        await apiClient.declineLinkRequest(request.id);
      } catch (err) {
        if (apiErrorCode(err) !== "REQUEST_CLOSED") throw err;
        const status = await apiClient.getLinkRequestStatus(request.id);
        if (status !== "approved") return;
        const phones = await apiClient.listDevices();
        const phone = phones.find(
          (p) => p.hardwarePublicKey === request.hardwarePublicKey
        );
        if (phone) {
          await apiClient.startDeviceRemoval(phone.id);
          await apiClient.removeDevice(phone.id);
        }
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: LINK_REQUESTS_KEY });
      void queryClient.invalidateQueries({ queryKey: PHONES_KEY });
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
      // Reserved first, so two phones removing each other cannot both delete
      // a key; recorded once the key is gone. A confirm that never arrives is
      // recorded by the server when it next sees the key missing.
      await apiClient.startDeviceRemoval(phone.id);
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
  const { data: account } = useAccount();
  return useMutation({
    mutationFn: async () => {
      // A recovery waiting out its delay holds this phone's new key for the
      // signer it will install. Enrolling here would replace that key.
      if (account?.pendingApprovalSigner) {
        throw new ApiError("a recovery is under way on this phone", 409, {
          code: "ROTATION_PENDING",
        });
      }
      if (SEED_DEMO) {
        return apiClient.createLinkRequest({
          platform: devicePlatform(),
          attestation: "demo",
          nonce: "demo",
          deviceName: thisPhoneName(),
        });
      }
      // Asking again would make a new key and discard this one, which may
      // already be on the signer or waiting on a request: carry on with it.
      const current = await hardwareKey.getPublicKey();
      if (current) {
        const [phones, requests] = await Promise.all([
          apiClient.listDevices(),
          apiClient.listLinkRequests(),
        ]);
        if (phones.some((p) => p.hardwarePublicKey === current)) {
          throw new ApiError("this phone can already approve", 409, {
            code: "ALREADY_LINKED",
          });
        }
        const open = requests.find((r) => r.hardwarePublicKey === current);
        if (open) return { id: open.id, expiresAt: open.expiresAt };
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
