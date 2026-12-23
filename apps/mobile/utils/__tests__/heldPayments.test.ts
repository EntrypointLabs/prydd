import {
  heldPaymentEntries,
  joinPendingSends,
  statusLabel,
} from "@/utils/activity";
import { receiptContent } from "@/utils/receipt";
import {
  clockLabel,
  approvingHere,
  nextHeldRead,
  readHeldPayments,
  wasApprovedHere,
  SENT_FOR_MS,
  type HeldPayment,
  type HeldPaymentsResponse,
} from "../heldPayments";

const NOW = Date.parse("2026-12-23T12:00:00.000Z");
const at = (seconds: number) => new Date(NOW + seconds * 1000).toISOString();

type Run = HeldPaymentsResponse["payments"][number]["runs"][number];
const payment = (run: Partial<Run>, id = "s1") => ({
  id,
  rail: "wallet" as const,
  recipientLabel: "Tolu",
  toAddress: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  decimals: 6,
  amountRaw: "600000000",
  feeRaw: "0",
  bank: null,
  repeat: "once" as const,
  startsAt: at(300),
  createdAt: at(0),
  timeZone: "UTC",
  status: "active" as const,
  approvedLeft: 1,
  canApproveMore: false,
  needsReapproval: false,
  nextRunAt: at(300),
  runs: [
    {
      id: `${id}-0`,
      sequence: 0,
      dueAt: at(300),
      status: "approved" as const,
      failureReason: null,
      signature: null,
      transferId: null,
      ...run,
    },
  ],
});
const read = (
  payments: ReturnType<typeof payment>[],
  previous: HeldPayment[] = [],
  now = NOW,
  server = now
) =>
  readHeldPayments(
    { now: new Date(server).toISOString(), payments },
    previous,
    now
  );

describe("readHeldPayments", () => {
  it("counts down on the server's clock when the phone's is wrong", () => {
    const phone = NOW + 3_600_000;
    const [held] = read([payment({})], [], phone, NOW);
    expect(held.dueAt - phone).toBe(300_000);
  });

  it("knows the whole wait to the minute, whatever is left of it", () => {
    const created = { ...payment({}), createdAt: at(-2) };
    expect(read([created], [], NOW + 200_000)[0].waitSeconds).toBe(300);
  });

  it("holds the end still between reads a slow network spread apart", () => {
    const first = read([payment({})]);
    const [again] = read([payment({})], first, NOW + 1_400, NOW + 600);
    expect(again.dueAt).toBe(first[0].dueAt);
  });

  it("shows one that was on screen as sent for a moment, then lets it go", () => {
    const waiting = read([payment({})]);
    const gone = [payment({ status: "sent" })];
    const sent = read(gone, waiting, NOW + 1_000);
    expect(sent).toMatchObject([{ state: "sent", sentAt: NOW + 1_000 }]);
    expect(read(gone, sent, NOW + 1_500)).toHaveLength(1);
    expect(read(gone, sent, NOW + 1_000 + SENT_FOR_MS)).toEqual([]);
  });

  it("never announces one that went out before the app was opened", () => {
    expect(read([payment({ status: "sent" })])).toEqual([]);
  });

  it("keeps one that needs the Consumer, soonest first", () => {
    const held = read([
      payment({}, "later"),
      payment({ status: "failed", dueAt: at(-60) }, "failed"),
    ]);
    expect(held.map(({ id, state }) => [id, state])).toEqual([
      ["failed", "failed"],
      ["later", "waiting"],
    ]);
  });
});

it("asks again when the wait ends, and closely while one goes out", () => {
  const next = (run: Partial<Run>, now = NOW) =>
    nextHeldRead(read([payment(run)]), now);
  expect(nextHeldRead([], NOW)).toBe(60_000);
  expect(next({})).toBe(30_000);
  expect(next({}, NOW + 290_000)).toBe(10_000);
  expect(next({}, NOW + 310_000)).toBe(2_000);
  expect(next({ status: "sending" })).toBe(2_000);
});

it("knows a wait this phone started, from before the reply", async () => {
  const during = await approvingHere("mine", () =>
    Promise.resolve({ status: "approved", known: wasApprovedHere("mine") })
  );
  expect(during.known).toBe(true);
  expect(wasApprovedHere("mine")).toBe(true);
  await approvingHere("dropped", () =>
    Promise.resolve({ status: "cancelled" })
  );
  expect(wasApprovedHere("dropped")).toBe(false);
  expect(wasApprovedHere("another-phone")).toBe(false);
  expect(wasApprovedHere(undefined)).toBe(false);
});

it("reads as a clock", () => {
  expect(clockLabel(300)).toBe("05:00");
  expect(clockLabel(9)).toBe("00:09");
  expect(clockLabel(3_600)).toBe("1:00:00");
});

describe("in Activity", () => {
  it("is a row with no receipt until the transfer takes over", () => {
    const held = read([payment({ status: "sending", signature: "sig" })]);
    const [row] = heldPaymentEntries(held, [], "me");
    expect(statusLabel(row)).toBe("Sending…");
    expect(receiptContent(row, { nameOf: () => null, me: "Me" })).toBeNull();
    expect(
      heldPaymentEntries(held, [{ id: "t", signature: "sig" }], "me")
    ).toEqual([]);
  });

  it("joins pending sends until another row comes between them", () => {
    const [send] = heldPaymentEntries(
      read([payment({ status: "approved" })]),
      [],
      "me"
    );
    const row = (id: string) => ({ ...send, id });
    const paid = { ...send, id: "paid", kind: "payment" as const };
    const rows = joinPendingSends([
      row("a"),
      row("b"),
      { ...paid, held: undefined },
      row("c"),
    ]);
    expect(rows.map(({ together }) => together?.map(({ id }) => id))).toEqual([
      ["a", "b"],
      undefined,
      ["c"],
    ]);
    expect(new Set(rows.map(({ id }) => id)).size).toBe(3);
  });

  it("reads like any other send once it has gone out", () => {
    const [send] = heldPaymentEntries(
      read([payment({ status: "approved" })]),
      [],
      "me"
    );
    const sent = { ...send, held: { ...send.held!, state: "sent" as const } };
    expect(statusLabel(sent)).toBe("Sent");
    expect(joinPendingSends([sent, send])[0]).toBe(sent);
  });
});
