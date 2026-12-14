import type {
  DeviceView,
  LinkRequest,
  LinkRequestStatus,
  SignerKeys,
} from "@/utils/apiClient";
import { SEED_DEMO } from "@/utils/devSeed";

/**
 * A stateful stand-in for the phone-linking endpoints under
 * EXPO_PUBLIC_SEED_DEMO, so both sides can be walked on a simulator, where the
 * device key cannot sign.
 *
 * By default the simulator is the old phone, with a Seeker asking to join.
 * `EXPO_PUBLIC_SEED_PHONE=new` makes it the new phone instead, which the
 * Account does not know yet. A Metro reload resets it.
 */
export const DEMO_NEW_PHONE =
  SEED_DEMO && process.env.EXPO_PUBLIC_SEED_PHONE === "new";

const IPHONE_KEY = "02demo00iphone";
const SEEKER_KEY = "03demo00seeker";
const APPROVE_AFTER_MS = 6_000;

const iphone = (named: boolean): DeviceView => ({
  id: "demo-iphone",
  name: named ? "iPhone 17 Pro" : null,
  platform: "ios",
  hardwarePublicKey: IPHONE_KEY,
  addedAt: named ? new Date(Date.now() - 40 * 86_400_000).toISOString() : null,
});

const seeker = (): DeviceView => ({
  id: "demo-seeker",
  name: "Solana Seeker",
  platform: "android",
  hardwarePublicKey: SEEKER_KEY,
  addedAt: new Date().toISOString(),
});

let phones: DeviceView[] = [iphone(false)];
let requests: LinkRequest[] = DEMO_NEW_PHONE
  ? []
  : [
      {
        id: "demo-link",
        deviceName: "Solana Seeker",
        platform: "android",
        hardwarePublicKey: SEEKER_KEY,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      },
    ];
let askedAt: number | null = null;

const delay = <T>(value: T, ms = 600) =>
  new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

export const demoPhones = {
  thisKey: () => (DEMO_NEW_PHONE ? SEEKER_KEY : IPHONE_KEY),

  list: () => delay([...phones], 200),

  requests: () => delay([...requests], 200),

  signerKeys: (): Promise<SignerKeys> =>
    delay({
      organizationId: "demo-org",
      turnkeyUserId: "demo-user",
      keys: [...phones, ...requests].map((p) => ({
        apiKeyId: `api-${p.hardwarePublicKey}`,
        publicKey: p.hardwarePublicKey,
      })),
    }),

  ask: () => {
    askedAt = Date.now();
    return delay({
      id: "demo-link",
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
  },

  status: (): Promise<LinkRequestStatus> => {
    if (askedAt !== null && Date.now() - askedAt > APPROVE_AFTER_MS) {
      phones = [iphone(true), seeker()];
      return delay("approved", 200);
    }
    return delay("pending", 200);
  },

  approve: () => {
    requests = [];
    phones = [iphone(true), seeker()];
    return delay(undefined, 1_200);
  },

  decline: () => {
    requests = [];
    return delay(undefined);
  },

  remove: (id: string) => {
    phones = phones.filter((p) => p.id !== id);
    return delay(undefined, 1_000);
  },
};
