import type { HeldPaymentsResponse } from "@/utils/heldPayments";
import type { TransferListResponse } from "@/utils/apiClient";
import type { UnsignedRuns } from "@/utils/scheduled";

type Held = HeldPaymentsResponse["payments"][number];

const SENDING_FOR_MS = 3_000;
const LISTED_FOR_MS = 600_000;
/** Shortens every demo wait, for recordings. */
const WAIT_SECONDS = Number(process.env.EXPO_PUBLIC_SEED_HELD_SECONDS) || null;

let held: { payment: Held; dueAt: number }[] = [];

function asOf({ payment, dueAt }: (typeof held)[number], now: number): Held {
  const status =
    payment.status === "cancelled"
      ? "cancelled"
      : now < dueAt
        ? "approved"
        : now < dueAt + SENDING_FOR_MS
          ? "sending"
          : "sent";
  return {
    ...payment,
    status:
      status === "sent"
        ? "ended"
        : status === "cancelled"
          ? "cancelled"
          : "active",
    runs: payment.runs.map((run) => ({
      ...run,
      status,
      transferId: status === "sent" ? `${payment.id}-sent` : null,
    })),
  };
}

export function seedHoldSend(input: {
  toAddress: string;
  recipientLabel: string;
  mint: string;
  amountRaw: string;
  delaySeconds: number;
}): UnsignedRuns {
  const now = Date.now();
  const id = `demo-held-${now}`;
  const dueAt = now + (WAIT_SECONDS ?? input.delaySeconds) * 1000;
  const due = new Date(dueAt).toISOString();
  held.push({
    dueAt,
    payment: {
      id,
      rail: "wallet",
      recipientLabel: input.recipientLabel,
      toAddress: input.toAddress,
      mint: input.mint,
      decimals: input.mint.startsWith("So1") ? 9 : 6,
      amountRaw: input.amountRaw,
      feeRaw: "0",
      bank: null,
      repeat: "once",
      startsAt: due,
      createdAt: new Date(now).toISOString(),
      timeZone: "UTC",
      status: "active",
      approvedLeft: 1,
      canApproveMore: false,
      needsReapproval: false,
      nextRunAt: due,
      runs: [
        {
          id: `${id}-0`,
          sequence: 0,
          dueAt: due,
          status: "approved",
          failureReason: null,
          signature: null,
          transferId: null,
        },
      ],
    },
  });
  return { scheduleId: id, feeRaw: "0", runs: [] };
}

export function seedHeldPayments(): HeldPaymentsResponse {
  const now = Date.now();
  return {
    now: new Date(now).toISOString(),
    payments: held
      .filter(({ dueAt }) => now < dueAt + LISTED_FOR_MS)
      .map((entry) => asOf(entry, now))
      .filter(({ status }) => status !== "cancelled"),
  };
}

export function seedHeldPayment(id: string): Held | null {
  const entry = held.find(({ payment }) => payment.id === id);
  return entry ? asOf(entry, Date.now()) : null;
}

export function seedCancelHeld(id: string): boolean {
  const entry = held.find(({ payment }) => payment.id === id);
  if (!entry) return false;
  if (Date.now() < entry.dueAt)
    held = held.map((other) =>
      other === entry
        ? { ...other, payment: { ...other.payment, status: "cancelled" } }
        : other
    );
  return true;
}

/** The transfers that take over from held payments once they have gone out. */
export function seedSentHeld(
  fromAddress: string
): TransferListResponse["transfers"] {
  const now = Date.now();
  return held.flatMap((entry) => {
    const { payment, dueAt } = entry;
    const { toAddress, mint, amountRaw, decimals } = payment;
    if (asOf(entry, now).runs[0].status !== "sent") return [];
    if (!toAddress || !mint || !amountRaw) return [];
    const at = new Date(dueAt).toISOString();
    return [
      {
        id: `${payment.id}-sent`,
        direction: "SEND" as const,
        mint,
        amountRaw,
        decimals: decimals ?? undefined,
        fromAddress,
        toAddress,
        status: "CONFIRMED" as const,
        signature: null,
        memo: null,
        kind: "transfer" as const,
        merchantName: null,
        createdAt: at,
        confirmedAt: at,
      },
    ];
  });
}
