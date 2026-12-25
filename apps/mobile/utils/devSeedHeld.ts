import { getUsdcMint } from "@/utils/cluster";
import { SEED_LOCK } from "@/utils/devSeedTimeLock";
import type { HeldPaymentsResponse } from "@/utils/heldPayments";
import type { TransferListResponse } from "@/utils/apiClient";
import type { UnsignedRuns } from "@/utils/scheduled";

type Held = HeldPaymentsResponse["payments"][number];

const SENDING_FOR_MS = 3_000;
const LISTED_FOR_MS = 600_000;
/** Shortens every demo wait, for recordings. */
const WAIT_SECONDS = Number(process.env.EXPO_PUBLIC_SEED_HELD_SECONDS) || null;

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

interface HoldInput {
  toAddress: string;
  recipientLabel: string;
  mint: string;
  amountRaw: string;
  delaySeconds: number;
}

function hold(input: HoldInput, approvedAt: number) {
  const id = `demo-held-${approvedAt}`;
  const dueAt = approvedAt + (WAIT_SECONDS ?? input.delaySeconds) * 1000;
  const due = new Date(dueAt).toISOString();
  const payment: Held = {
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
    createdAt: new Date(approvedAt).toISOString(),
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
  };
  return { payment, dueAt };
}

/** Already waiting when the demo opens, so nobody has to send first. */
const STARTING_SENDS = [
  { to: "Dep3kQe7VbN2mXc9pLs4dRw6TzYu8oJi1gHa5Kf8Ab2", usd: 600, ago: 45 },
  { to: "Leg3kQe7VbN2mXc9pLs4dRw6TzYu8oJi1gHa5Kf8Ab3", usd: 800, ago: 30 },
  { to: "Dep3kQe7VbN2mXc9pLs4dRw6TzYu8oJi1gHa5Kf8Ab2", usd: 700, ago: 10 },
];

let held = STARTING_SENDS.map(({ to, usd, ago }) =>
  hold(
    {
      toAddress: to,
      recipientLabel: `${to.slice(0, 4)}...${to.slice(-4)}`,
      mint: getUsdcMint(),
      amountRaw: `${usd}000000`,
      delaySeconds: SEED_LOCK.delaySeconds,
    },
    Date.now() - ago * 1000
  )
);

export function seedHoldSend(input: HoldInput): UnsignedRuns {
  const entry = hold(input, Date.now());
  held.push(entry);
  return { scheduleId: entry.payment.id, feeRaw: "0", runs: [] };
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
