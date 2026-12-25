import { describe, expect, it } from "vitest";

import { looksLikeAddress } from "../src/index.js";

const PAID = "3nF8kQ2wR5tY7uP1sX4vB6mH9jC0dG2aE5oL8iK3nQ4z";

describe("looksLikeAddress", () => {
  it("catches an address that matches at both ends", () => {
    expect(
      looksLikeAddress("3nF8xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxnQ4z", PAID),
    ).toBe(true);
    expect(
      looksLikeAddress("3nFxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxQ4z", PAID),
    ).toBe(true);
  });

  it("does not flag the address itself", () => {
    expect(looksLikeAddress(PAID, PAID)).toBe(false);
  });

  it("does not flag an address that matches at one end only", () => {
    expect(
      looksLikeAddress("3nF8kQ2wR5tY7uP1sX4vB6mH9jC0dG2aE5oL8iK3aaaa", PAID),
    ).toBe(false);
    expect(
      looksLikeAddress("aaaakQ2wR5tY7uP1sX4vB6mH9jC0dG2aE5oL8iK3nQ4z", PAID),
    ).toBe(false);
  });
});
