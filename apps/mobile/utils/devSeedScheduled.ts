import { getUsdcMint } from "@/utils/cluster";
import type { Schedule } from "@/utils/scheduled";

const day = 86_400_000;

function at(daysAhead: number, hour: number): string {
  const date = new Date(Date.now() + daysAhead * day);
  date.setHours(hour, 0, 0, 0);
  return date.toISOString();
}

/** Two schedules, one to a wallet and one to a bank, for screenshots. */
export function seedSchedules(): Schedule[] {
  if (process.env.EXPO_PUBLIC_SEED_SCHEDULED === "empty") return [];
  return [
    {
      id: "demo-held",
      rail: "wallet",
      recipientLabel: "7xKX…gAsU",
      toAddress: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
      mint: getUsdcMint(),
      decimals: 6,
      amountRaw: "600000000",
      feeRaw: "0",
      bank: null,
      repeat: "once",
      startsAt: at(1, 9),
      timeZone: "UTC",
      status: "active",
      held: true,
      approvedLeft: 1,
      canApproveMore: false,
      needsReapproval: false,
      nextRunAt: at(1, 9),
      runs: [
        {
          id: "demo-held-0",
          sequence: 0,
          dueAt: at(1, 9),
          status: "approved",
          failureReason: null,
          signature: null,
          transferId: null,
        },
      ],
    },
    {
      id: "demo-rent",
      rail: "wallet",
      recipientLabel: "Tolu Adeyemi",
      toAddress: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
      mint: getUsdcMint(),
      decimals: 6,
      amountRaw: "250000000",
      feeRaw: "1250000",
      bank: null,
      repeat: "monthly",
      startsAt: at(-27, 9),
      timeZone: "Africa/Lagos",
      status: "active",
      held: false,
      approvedLeft: 11,
      canApproveMore: false,
      needsReapproval: false,
      nextRunAt: at(3, 9),
      runs: [
        {
          id: "demo-rent-0",
          sequence: 0,
          dueAt: at(-27, 9),
          status: "sent",
          failureReason: null,
          signature: null,
          transferId: null,
        },
        {
          id: "demo-rent-1",
          sequence: 1,
          dueAt: at(3, 9),
          status: "approved",
          failureReason: null,
          signature: null,
          transferId: null,
        },
        {
          id: "demo-rent-2",
          sequence: 2,
          dueAt: at(34, 9),
          status: "approved",
          failureReason: null,
          signature: null,
          transferId: null,
        },
      ],
    },
    {
      id: "demo-allowance",
      rail: "bank",
      recipientLabel: "Chidi Okafor",
      toAddress: null,
      mint: null,
      decimals: null,
      amountRaw: null,
      feeRaw: null,
      bank: {
        bankCode: "058",
        accountNumber: "0123456789",
        accountName: "Chidi Okafor",
        bankName: "GTBank",
        logoKey: "gtbank",
        amountMinor: "5000000",
        currency: "NGN",
        routeId: "paj:usdc-ngn",
      },
      repeat: "weekly",
      startsAt: at(-6, 8),
      timeZone: "Africa/Lagos",
      status: "active",
      held: false,
      approvedLeft: 0,
      canApproveMore: false,
      needsReapproval: false,
      nextRunAt: at(1, 8),
      runs: [
        {
          id: "demo-allowance-1",
          sequence: 1,
          dueAt: at(1, 8),
          status: "approved",
          failureReason: null,
          signature: null,
          transferId: null,
        },
      ],
    },
  ];
}
