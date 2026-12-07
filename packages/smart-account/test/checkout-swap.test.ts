import { Keypair, PublicKey } from "@solana/web3.js";
import { generated } from "@sqds/smart-account";
import { describe, expect, it } from "vitest";

import {
  checkoutSwapPolicyAction,
  readCheckoutSwapPolicy,
} from "../src/checkout-swap.js";
import { JUPITER_PROGRAM_ID } from "../src/programs.js";

const terms = {
  vaultSettlementAccount: Keypair.generate().publicKey,
  settlementMint: new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"),
  settlementAccount: Keypair.generate().publicKey,
};

function payload(): generated.ProgramInteractionPolicyCreationPayload {
  const action = checkoutSwapPolicyAction({
    policySeed: 3n,
    primary: Keypair.generate().publicKey,
    guard: Keypair.generate().publicKey,
    terms,
  });
  if (
    action.__kind !== "PolicyCreate" ||
    action.policyCreationPayload.__kind !== "ProgramInteraction"
  ) {
    throw new Error("unexpected action");
  }
  return action.policyCreationPayload.fields[0];
}

describe("readCheckoutSwapPolicy", () => {
  it("reads back exactly what the builder pinned", () => {
    expect(readCheckoutSwapPolicy(payload())).toEqual(terms);
  });

  it("reads a payload decoded from its on-chain bytes", () => {
    const beet = generated.programInteractionPolicyCreationPayloadBeet;
    const built = payload();
    const [bytes] = beet.toFixedFromValue(built).serialize(built);
    const [decoded] = beet.toFixedFromData(bytes, 0).deserialize(bytes);
    expect(readCheckoutSwapPolicy(decoded)).toEqual(terms);
  });

  it("refuses a policy with a spending limit attached", () => {
    const p = payload();
    p.spendingLimits = [
      {
        mint: terms.settlementMint,
        timeConstraints: {
          start: 0,
          expiration: null,
          period: { __kind: "Daily" },
        },
        quantityConstraints: { maxPerPeriod: 1 },
      } as never,
    ];
    expect(readCheckoutSwapPolicy(p)).toBeNull();
  });

  it("refuses a policy with a hook", () => {
    const p = payload();
    p.postHook = {
      numExtraAccounts: 0,
      accountConstraints: [],
      instructionData: new Uint8Array(),
      programId: JUPITER_PROGRAM_ID,
      passInnerInstructions: false,
    };
    expect(readCheckoutSwapPolicy(p)).toBeNull();
  });

  it("refuses a destination widened to a second account", () => {
    const p = payload();
    const pin = p.instructionsConstraints[1]!.accountConstraints[1]!;
    if (pin.accountConstraint.__kind !== "Pubkey") throw new Error();
    pin.accountConstraint.fields[0].push(Keypair.generate().publicKey);
    expect(readCheckoutSwapPolicy(p)).toBeNull();
  });

  it("refuses a dropped fee pin", () => {
    const p = payload();
    p.instructionsConstraints[0]!.accountConstraints.pop();
    expect(readCheckoutSwapPolicy(p)).toBeNull();
  });

  it("refuses a transfer constraint that admits other Token instructions", () => {
    const p = payload();
    p.instructionsConstraints[1]!.dataConstraints = [];
    expect(readCheckoutSwapPolicy(p)).toBeNull();
  });

  it("refuses a third program", () => {
    const p = payload();
    p.instructionsConstraints.push({
      programId: Keypair.generate().publicKey,
      accountConstraints: [],
      dataConstraints: [],
    });
    expect(readCheckoutSwapPolicy(p)).toBeNull();
  });
});
