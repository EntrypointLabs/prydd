import { startDraft, takeDraft } from "../scheduleDraft";
import type { ScheduleDraft } from "../scheduled";

let mockMade = 0;
jest.mock("expo-crypto", () => ({ randomUUID: () => `id-${++mockMade}` }));

const draft: ScheduleDraft = {
  rail: "wallet",
  toAddress: "address",
  recipientLabel: "Tolu",
  mint: "mint",
  symbol: "USDC",
  decimals: 6,
  iconUrl: null,
  amountRaw: "1000000",
};

it("opens only the draft this app started", () => {
  expect(takeDraft(undefined)).toBeNull();
  const id = startDraft(draft);
  expect(takeDraft(id)).toBe(draft);
  // What a link could carry in place of an id.
  expect(takeDraft(JSON.stringify({ ...draft, decimals: 9 }))).toBeNull();
});

it("forgets a draft once another is started", () => {
  const first = startDraft(draft);
  startDraft(draft);
  expect(takeDraft(first)).toBeNull();
});
