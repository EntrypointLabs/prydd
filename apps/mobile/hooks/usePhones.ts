import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Device from "expo-device";

import { useAccount } from "@/hooks/useAccount";
import { devicePlatform, hardwareKey } from "@/modules/hardware-key/src";
import {
  addPhoneKey,
  removePhoneKey,
} from "@/modules/hardware-key/src/turnkeyKeys";
import { apiClient, type DeviceView } from "@/utils/apiClient";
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
      await apiClient.approveLinkRequest(request.id, {
        deviceName: thisPhoneName(),
        platform: devicePlatform(),
      });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: PHONES_KEY });
    },
  });
}

export function useDeclineLink() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiClient.declineLinkRequest(id),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: LINK_REQUESTS_KEY });
    },
  });
}

export function useRemovePhone() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (phone: DeviceView) => {
      const signer = await apiClient.getSignerKeys();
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
