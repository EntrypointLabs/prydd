import type { SwapQuoteResponse } from "@/utils/apiClient";
import { bindSwapQuote, PRYDD_FEE_WALLET } from "@/utils/swapTerms";

const request = { inputMint: "sol", outputMint: "usdc", amountRaw: "1000" };
const quoted: SwapQuoteResponse = {
  quoteId: "quote",
  inputMint: "sol",
  outputMint: "usdc",
  amountInRaw: "1000",
  amountOutRaw: "7000",
  minAmountOutRaw: "6965",
  slippageBps: 50,
  venue: "Whirlpool",
  expiresAt: 1_800_000_000,
};

describe("bindSwapQuote", () => {
  it("accepts a quote for what was asked", () => {
    expect(bindSwapQuote(request, quoted)).toMatchObject({
      quoteId: "quote",
      amountInRaw: "1000",
      outAmountRaw: "7000",
      minOutAmountRaw: "6965",
    });
  });

  it("carries the route, and an empty one from a backend that sends none", () => {
    expect(
      bindSwapQuote(request, { ...quoted, venues: ["AlphaQ", "SolFi V2"] })
        ?.venues
    ).toEqual(["AlphaQ", "SolFi V2"]);
    expect(bindSwapQuote(request, quoted)?.venues).toEqual([]);
  });

  it("refuses a quote that pays more than was asked", () => {
    expect(
      bindSwapQuote(request, { ...quoted, amountInRaw: "10000" })
    ).toBeNull();
  });

  it("refuses a quote for another pair", () => {
    expect(bindSwapQuote(request, { ...quoted, inputMint: "jup" })).toBeNull();
    expect(bindSwapQuote(request, { ...quoted, outputMint: "jup" })).toBeNull();
  });

  it("works out the floor itself instead of showing the one it was sent", () => {
    const bound = bindSwapQuote(request, {
      ...quoted,
      minAmountOutRaw: "6999",
    });
    expect(bound?.minOutAmountRaw).toBe("6965");
  });

  it("refuses a quote that may settle further short than this app allows", () => {
    expect(
      bindSwapQuote(request, { ...quoted, slippageBps: 9_999 })
    ).toBeNull();
  });

  it("refuses a quote that pays out nothing", () => {
    expect(bindSwapQuote(request, { ...quoted, amountOutRaw: "0" })).toBeNull();
  });
});

describe("bindSwapQuote with the swap fee", () => {
  const asked = { ...request, fee: true };
  const priced = { ...quoted, feeRaw: "34", feeTo: PRYDD_FEE_WALLET };

  it("takes the fee out of what is received and keeps the quoted amount for checking", () => {
    expect(bindSwapQuote(asked, priced)).toMatchObject({
      outAmountRaw: "7000",
      minOutAmountRaw: "6965",
      feeRaw: "34",
      receiveAmountRaw: "6966",
      minReceiveAmountRaw: "6931",
    });
  });

  it("charges nothing when the quote names no fee", () => {
    expect(bindSwapQuote(asked, quoted)).toMatchObject({
      feeRaw: "0",
      receiveAmountRaw: "7000",
      minReceiveAmountRaw: "6965",
    });
  });

  it("refuses a fee that is not the one this app works out", () => {
    expect(bindSwapQuote(asked, { ...priced, feeRaw: "35" })).toBeNull();
    expect(bindSwapQuote(asked, { ...priced, feeRaw: "0" })).toBeNull();
  });

  it("refuses a fee paid to anyone but Prydd", () => {
    expect(
      bindSwapQuote(asked, { ...priced, feeTo: "SomeoneElse1111" })
    ).toBeNull();
    expect(bindSwapQuote(asked, { ...priced, feeTo: undefined })).toBeNull();
  });

  it("refuses a fee that was not asked for", () => {
    expect(bindSwapQuote(request, priced)).toBeNull();
  });
});

describe("bindSwapQuote with a Plus member's fee", () => {
  const asked = { ...request, fee: true, plusFee: true };
  const standard = { ...quoted, feeRaw: "34", feeTo: PRYDD_FEE_WALLET };
  const member = { ...standard, feeRaw: "17" };

  it("takes the member's rate and says which rate it is", () => {
    expect(bindSwapQuote(asked, member)).toMatchObject({
      feeRaw: "17",
      feeLabel: "0.25%",
      receiveAmountRaw: "6983",
    });
  });

  it("still takes the standard rate for someone who is not a member", () => {
    expect(bindSwapQuote(asked, standard)).toMatchObject({
      feeRaw: "34",
      feeLabel: "0.5%",
    });
  });

  it("refuses the member's rate when only the standard one was asked for", () => {
    expect(bindSwapQuote({ ...request, fee: true }, member)).toBeNull();
  });

  it("refuses any rate that is neither", () => {
    expect(bindSwapQuote(asked, { ...standard, feeRaw: "20" })).toBeNull();
  });
});

describe("bindSwapQuote asked for an amount to receive", () => {
  const asked = { inputMint: "sol", outputMint: "usdc", receiveRaw: "6931" };
  const priced = { ...quoted, feeRaw: "34", feeTo: PRYDD_FEE_WALLET };

  it("takes what is paid from the quote when its floor covers the amount", () => {
    expect(bindSwapQuote({ ...asked, fee: true }, priced)).toMatchObject({
      amountInRaw: "1000",
      minReceiveAmountRaw: "6931",
    });
  });

  it("refuses a quote that could settle short of the amount", () => {
    expect(
      bindSwapQuote({ ...asked, receiveRaw: "6932", fee: true }, priced)
    ).toBeNull();
  });

  it("refuses a quote sized well past the amount", () => {
    expect(
      bindSwapQuote({ ...asked, receiveRaw: "6000", fee: true }, priced)
    ).toBeNull();
  });

  it("refuses a quote that names nothing to pay", () => {
    expect(
      bindSwapQuote({ ...asked, fee: true }, { ...priced, amountInRaw: "0" })
    ).toBeNull();
  });
});
