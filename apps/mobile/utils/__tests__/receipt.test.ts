import type { ActivityEntry } from "@/utils/activity";
import { getUsdcMint } from "@/utils/cluster";
import { receiptContent } from "@/utils/receipt";

const ADDRESS = "7i4dwQ9xL7mQwR2sT4vB6nH8jC3dF5aZ1yU2eW4rTunde";
const SIGNATURE = "CeELiXWrXPaBsA7nWNYPYCeELiXWrXPaBsA7nWNYPY";

function entry(over: Partial<ActivityEntry> = {}): ActivityEntry {
  return {
    id: "1",
    direction: "send",
    status: "confirmed",
    kind: "transfer",
    merchantName: null,
    mint: getUsdcMint(),
    amountRaw: "120000000",
    decimals: 6,
    tokenSymbol: "USDC",
    self: "self",
    counterparty: ADDRESS,
    signature: SIGNATURE,
    memo: null,
    createdAt: "2026-12-09T15:47:00.000Z",
    confirmedAt: "2026-12-09T15:47:05.000Z",
    ...over,
  };
}

const nobody = { nameOf: () => null, me: null };
const withTunde = { nameOf: () => "Tunde", me: "gift" };
const everything = (content: ReturnType<typeof receiptContent>) =>
  JSON.stringify(content);

describe("receiptContent", () => {
  it("names a saved contact and keeps the short address beside it", () => {
    const content = receiptContent(entry(), withTunde);
    expect(content?.headline).toBe("Sent to Tunde");
    expect(content?.amount).toBe("$120.00");
    expect(content?.type).toBe("Transfer");
    expect(content?.details).toEqual([
      { label: "Date", value: expect.stringContaining("Dec 9, 2026") },
      { label: "From", value: "gift" },
      { label: "To", value: "Tunde" },
      { label: "Wallet", value: "7i4d…unde" },
      { label: "Fee", value: "Free" },
    ]);
    expect(content?.reference).toBe("CeEL…NYPY");
    expect(content?.year).toBe("2026");
  });

  it("names the fee in what was sent", () => {
    const feeOf = (over: Partial<ActivityEntry>) =>
      receiptContent(entry(over), nobody)?.details.find(
        ({ label }) => label === "Fee"
      )?.value;
    expect(feeOf({ feeRaw: "100000" })).toBe("$0.10");
    expect(
      feeOf({
        mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
        tokenSymbol: "JUP",
        tokenName: "Jupiter",
        feeRaw: "212766",
      })
    ).toBe("0.2128 JUP");
  });

  it("never prints a full address or signature", () => {
    const content = everything(receiptContent(entry(), nobody));
    expect(content).not.toContain(ADDRESS);
    expect(content).not.toContain(SIGNATURE);
    expect(content).toContain("Sent to 7i4d…unde");
  });

  it("does not claim money moved when the transfer failed", () => {
    const content = receiptContent(entry({ status: "failed" }), withTunde);
    expect(content?.headline).toBe("Transfer to Tunde");
    expect(content?.status).toEqual({ label: "Failed", tone: "failed" });
  });

  it("names the merchant on a Payment", () => {
    const content = receiptContent(
      entry({ kind: "payment", merchantName: "Sabi Market" }),
      nobody
    );
    expect(content?.headline).toBe("Paid Sabi Market");
    expect(content?.type).toBe("Payment");
  });

  it("leads a bank send with the naira and shows only the last four digits", () => {
    const content = receiptContent(
      entry({
        amountRaw: "31250000",
        ramp: {
          direction: "send",
          orderStatus: "completed",
          fiatCurrency: "NGN",
          fiatAmountMinor: "5000000",
          fiatDecimals: 2,
          rate: "1600",
          feeMinor: null,
          counterpartyName: "Adaeze Okonkwo",
          bankName: "Guaranty Trust Bank",
          bankCode: "058",
          logoKey: null,
          accountLast4: "4471",
        } as ActivityEntry["ramp"],
      }),
      nobody
    );
    expect(content?.headline).toBe("Sent to Adaeze Okonkwo");
    expect(content?.amount).toBe("₦50,000");
    expect(content?.status).toEqual({ label: "Completed", tone: "done" });
    expect(content?.details).toEqual(
      expect.arrayContaining([
        { label: "To", value: "Adaeze Okonkwo" },
        { label: "Bank", value: "Guaranty Trust Bank" },
        { label: "Account", value: "•••• 4471" },
        { label: "You paid", value: "$31.25" },
        { label: "Rate", value: "₦1,600 = $1" },
      ])
    );
  });

  it("only says Sent once the bank payout has completed", () => {
    const withPayout = (orderStatus: string) =>
      receiptContent(
        entry({
          amountRaw: "31250000",
          ramp: {
            direction: "send",
            orderStatus,
            fiatCurrency: "NGN",
            fiatAmountMinor: "5000000",
            fiatDecimals: 2,
            rate: "1600",
            feeMinor: null,
            counterpartyName: "Adaeze Okonkwo",
            bankName: "Guaranty Trust Bank",
            bankCode: "058",
            logoKey: null,
            accountLast4: "4471",
          } as ActivityEntry["ramp"],
        }),
        nobody
      );
    for (const orderStatus of ["processing", "failed", "returned"]) {
      expect(withPayout(orderStatus)?.headline).toBe(
        "Bank transfer to Adaeze Okonkwo"
      );
    }
  });

  it("leads a swap with what was received", () => {
    const content = receiptContent(
      entry({
        direction: "receive",
        isSwap: true,
        swap: {
          pay: {
            mint: "So11111111111111111111111111111111111111112",
            amountRaw: "350000000",
            decimals: 9,
            symbol: "SOL",
          },
          receive: {
            mint: getUsdcMint(),
            amountRaw: "50000000",
            decimals: 6,
            symbol: "USDC",
          },
          venues: ["Jupiter"],
        },
      }),
      nobody
    );
    expect(content?.headline).toBe("Swapped SOL to USDC");
    expect(content?.amount).toBe("+$50.00");
    expect(content?.details).toContainEqual({
      label: "You paid",
      value: "0.35 SOL",
    });
  });

  it("has nothing to share for events that moved no money", () => {
    expect(receiptContent(entry({ kind: "security" }), nobody)).toBeNull();
    expect(receiptContent(entry({ kind: "awaiting" }), nobody)).toBeNull();
  });
});
