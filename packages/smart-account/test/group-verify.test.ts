import { Buffer } from "buffer";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { describe, expect, it } from "vitest";

import {
  associatedTokenAddress,
  buildApproveGroupPayment,
  buildCloseGroupPayment,
  buildDeclineGroupPayment,
  buildProposeGroupPayment,
  buildProvisionGroup,
  buildSpend,
  checkGroupMessage,
  deriveAccountAddresses,
  deriveGroupPolicies,
  groupPaymentMessage,
  groupPaymentTransfers,
  type GroupCheck,
} from "../src/index.js";

const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qJt1JfLKyD4NYDvtJZtKi4NVuw");
const feePayer = Keypair.generate().publicKey;
const signer = Keypair.generate().publicKey;
const other = Keypair.generate().publicKey;
const destination = Keypair.generate().publicKey;
const addresses = deriveAccountAddresses(9_001n);
const personal = deriveAccountAddresses(9_000n);
const policies = deriveGroupPolicies(addresses.settings, 2);
const terms = {
  mint: USDC,
  tokenProgram: TOKEN,
  decimals: 6,
  amount: 250_000_000n,
  destination,
};
const base = {
  feePayer,
  signer,
  settings: addresses.settings,
  personalVault: personal.vault,
  memberCount: 2,
};

function wire(ixs: TransactionInstruction[]): string {
  const message = new TransactionMessage({
    payerKey: feePayer,
    recentBlockhash: PublicKey.default.toBase58(),
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
      ...ixs,
    ],
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(message).serialize()).toString(
    "base64",
  );
}

const transfers = groupPaymentTransfers({ addresses, ...terms });
const alone = buildSpend({
  addresses,
  request: { mint: USDC, amount: terms.amount, destination },
  route: { kind: "spending-limit", policy: policies.limits[0]! },
  signers: [signer],
  decimals: 6,
  tokenProgram: TOKEN,
});

const setup: GroupCheck = {
  ...base,
  kind: "setup",
  members: [{ signer }, { signer: other }],
  dailyLimit: 100_000_000n,
  mint: USDC,
};

function provision(
  members: PublicKey[],
  { dailyLimit = 100_000_000n, timeLock = 86_400 } = {},
): TransactionInstruction[] {
  return buildProvisionGroup({
    addresses,
    members: members.map((key) => ({
      signer: key,
      maxPerPeriod: dailyLimit,
      period: "Daily" as const,
    })),
    mint: USDC,
    feePayer,
    timeLockSeconds: timeLock,
  }).steps;
}

const ASSOCIATED_TOKEN = new PublicKey(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
);

/** The fee payer opening `owner`'s USDC account if it is missing. */
function openFor(owner: PublicKey) {
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN,
    keys: [
      { pubkey: feePayer, isSigner: true, isWritable: true },
      {
        pubkey: associatedTokenAddress(owner, USDC, TOKEN),
        isSigner: false,
        isWritable: true,
      },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: USDC, isSigner: false, isWritable: false },
      {
        pubkey: new PublicKey("11111111111111111111111111111111"),
        isSigner: false,
        isWritable: false,
      },
      { pubkey: TOKEN, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

describe("checkGroupMessage", () => {
  it("accepts a payment within the member's own limit, with or without opening the recipient", () => {
    const check: GroupCheck = {
      ...base,
      ...terms,
      kind: "alone",
      memberIndex: 0,
    };
    expect(checkGroupMessage(wire([alone]), check)).toBeNull();
    const other = buildSpend({
      addresses,
      request: { mint: USDC, amount: terms.amount + 1n, destination },
      route: { kind: "spending-limit", policy: policies.limits[0]! },
      signers: [signer],
      decimals: 6,
      tokenProgram: TOKEN,
    });
    expect(checkGroupMessage(wire([other]), check)).not.toBeNull();
  });

  it("refuses a server that names the member's own Account as the group", () => {
    const own = deriveGroupPolicies(personal.settings, 2);
    const spend = buildSpend({
      addresses: personal,
      request: { mint: USDC, amount: terms.amount, destination },
      route: { kind: "spending-limit", policy: own.limits[0]! },
      signers: [signer],
      decimals: 6,
      tokenProgram: TOKEN,
    });
    expect(
      checkGroupMessage(wire([spend]), {
        ...base,
        ...terms,
        settings: personal.settings,
        kind: "alone",
        memberIndex: 0,
      }),
    ).toBe("This is not a group");
  });

  it("accepts the proposal it was shown and refuses another recipient", () => {
    const propose = buildProposeGroupPayment({
      addresses,
      policy: policies.shared,
      transactionIndex: 3n,
      proposer: signer,
      rentPayer: feePayer,
      transfers,
    });
    const check: GroupCheck = {
      ...base,
      ...terms,
      kind: "propose",
      transactionIndex: 3n,
    };
    expect(checkGroupMessage(wire(propose), check)).toBeNull();
    expect(
      checkGroupMessage(wire(propose), { ...check, destination: other }),
    ).not.toBeNull();
  });

  it("approves only when the proposal on chain is the payment shown", () => {
    const approve = [
      ...buildApproveGroupPayment({
        addresses,
        policy: policies.shared,
        transactionIndex: 4n,
        approver: signer,
        transfers,
      }),
      buildCloseGroupPayment({
        policy: policies.shared,
        transactionIndex: 4n,
        rentCollector: feePayer,
      }),
    ];
    const check: GroupCheck = {
      ...base,
      ...terms,
      kind: "approve",
      transactionIndex: 4n,
      proposed: groupPaymentMessage(addresses, transfers),
    };
    expect(checkGroupMessage(wire(approve), check)).toBeNull();
    // The recipient closed their empty account while it waited.
    expect(
      checkGroupMessage(wire([openFor(destination), ...approve]), check),
    ).toBeNull();
    expect(
      checkGroupMessage(wire([openFor(other), ...approve]), check),
    ).not.toBeNull();
    expect(
      checkGroupMessage(wire([...approve, openFor(destination)]), check),
    ).not.toBeNull();
    const bigger = groupPaymentTransfers({
      addresses,
      ...terms,
      amount: terms.amount * 10n,
    });
    expect(
      checkGroupMessage(wire(approve), {
        ...check,
        proposed: groupPaymentMessage(addresses, bigger),
      }),
    ).toBe("The payment waiting for approval is not the one shown");
  });

  it("accepts a decline and nothing smuggled beside it", () => {
    const decline = buildDeclineGroupPayment({
      policy: policies.shared,
      transactionIndex: 5n,
      signer,
    });
    const check: GroupCheck = {
      ...base,
      kind: "decline",
      transactionIndex: 5n,
    };
    expect(checkGroupMessage(wire([decline]), check)).toBeNull();
    const close = (rentCollector: PublicKey) =>
      buildCloseGroupPayment({
        policy: policies.shared,
        transactionIndex: 5n,
        rentCollector,
      });
    expect(
      checkGroupMessage(wire([decline, close(feePayer)]), check),
    ).toBeNull();
    expect(
      checkGroupMessage(wire([decline, close(other)]), check),
    ).not.toBeNull();
    expect(checkGroupMessage(wire([decline, alone]), check)).not.toBeNull();
  });

  it("accepts each provisioning step and refuses a step with anything beside it", () => {
    const steps = provision([signer, other]);
    for (const step of steps)
      expect(checkGroupMessage(wire([step]), setup)).toBeNull();
    expect(checkGroupMessage(wire([steps[0]!, alone]), setup)).not.toBeNull();
    expect(
      checkGroupMessage(wire([steps[0]!]), {
        ...setup,
        settings: personal.settings,
      }),
    ).toBe("This is not a group");
  });

  it("refuses setup steps that name anyone or any limit the group does not show", () => {
    const stranger = Keypair.generate().publicKey;
    for (const step of [
      ...provision([signer, stranger]),
      // The closing step names no limit, so only the policy steps differ.
      ...provision([signer, other], { dailyLimit: 900_000_000n }).slice(0, -1),
    ])
      expect(checkGroupMessage(wire([step]), setup)).not.toBeNull();
    const unlocked = provision([signer, other], { timeLock: 0 });
    expect(
      checkGroupMessage(wire([unlocked[unlocked.length - 1]!]), setup),
    ).not.toBeNull();
    expect(
      checkGroupMessage(wire([provision([signer, other])[0]!]), {
        ...setup,
        signer: other,
        members: [{ signer: other }, { signer }],
      }),
    ).not.toBeNull();
  });
});
