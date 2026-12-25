import { getUsdcMint } from "@/utils/cluster";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  buildCreateSpendingLimitPolicy,
  buildProvisionAccount,
  buildRemoveSpendingLimit,
  buildRotateApprovalSigner,
  buildRotatePrimarySigner,
  buildSpend,
  buildUpdateSpendingLimit,
  associatedTokenAddress,
  buildAddCheckoutSwapPolicy,
  buildApproveSettingsChange,
  buildCancelSettingsChange,
  buildMoveCheckoutSwapPolicy,
  deriveProposalAddress,
  describeTransaction,
  buildExecuteSettingsChange,
  buildRejectSettingsChange,
  deriveAccountAddresses,
  derivePolicyAddress,
  ROLE_PERMISSIONS,
  SETTINGS_TIME_LOCK_SECONDS,
  TOKEN_PROGRAM_ID,
  type StagedSettingsChange,
} from "@prydd/smart-account";

import {
  checkPayment,
  checkProvisioning,
  checkoutSwapConfig,
  checkRejection,
  checkStopsWaiting,
  checkSettings,
  checkSpend,
  checkTransfer,
} from "@/utils/verifyTransaction";

const USDC = new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
const addresses = deriveAccountAddresses(11n);
const vault = addresses.vault.toBase58();
const spendingLimitPolicy = derivePolicyAddress(addresses.settings, 1n);
const feePayer = Keypair.generate().publicKey;
const primary = Keypair.generate().publicKey;
const approval = Keypair.generate().publicKey;
const destination = Keypair.generate().publicKey;
const keys = { primary: primary.toBase58(), approval: approval.toBase58() };
const BLOCKHASH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";

const terms = {
  mint: USDC,
  maxPerUse: 100_000_000n,
  maxPerPeriod: 100_000_000n,
  period: "Daily" as const,
  destinations: [],
};

function compile(instructions: TransactionInstruction[]): string {
  const message = new TransactionMessage({
    payerKey: feePayer,
    recentBlockhash: BLOCKHASH,
    instructions,
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(message).serialize()).toString(
    "base64"
  );
}

function spend(amount: bigint, to: PublicKey = destination): string {
  return compile([
    buildSpend({
      addresses,
      request: { mint: USDC, amount, destination: to },
      route: { kind: "spending-limit", policy: spendingLimitPolicy },
      signers: [primary],
      decimals: 6,
      tokenProgram: TOKEN_PROGRAM_ID,
    }),
  ]);
}

function spendOnBothKeys(
  amount: bigint,
  to: PublicKey = destination,
  { mint = USDC, fee }: { mint?: PublicKey; fee?: bigint } = {}
): string {
  return compile([
    buildSpend({
      addresses,
      request: { mint, amount, destination: to },
      route: {
        kind: "two-signature",
        reason: "in-app",
        policy: derivePolicyAddress(addresses.settings, 2n),
      },
      signers: [primary, approval],
      decimals: 6,
      tokenProgram: TOKEN_PROGRAM_ID,
      fee: fee ? { destination: feePayer, amount: fee } : undefined,
    }),
  ]);
}

const expectedSpend = {
  vault,
  destination: destination.toBase58(),
  mint: USDC.toBase58(),
  amountRaw: "2500000",
};

describe("checkSpend", () => {
  it("accepts the transfer the Consumer confirmed", () => {
    expect(checkSpend(spend(2_500_000n), expectedSpend)).toBeNull();
  });

  it("refuses a different amount", () => {
    expect(checkSpend(spend(9_000_000n), expectedSpend)).toBe(
      "it sends a different amount"
    );
  });

  it("refuses a different destination", () => {
    const elsewhere = Keypair.generate().publicKey;
    expect(checkSpend(spend(2_500_000n, elsewhere), expectedSpend)).toBe(
      "it pays someone else"
    );
  });

  it("accepts both keys paying into the recipient's existing token account", () => {
    expect(checkSpend(spendOnBothKeys(2_500_000n), expectedSpend)).toBeNull();
  });

  it("refuses both keys paying into someone else's token account", () => {
    const elsewhere = Keypair.generate().publicKey;
    expect(
      checkSpend(spendOnBothKeys(2_500_000n, elsewhere), expectedSpend)
    ).toBe("it pays someone else");
  });

  describe("with a new recipient fee", () => {
    const token = Keypair.generate().publicKey;
    const dollars = new PublicKey(getUsdcMint());
    const check = (charged: bigint, shown: string, mint = token) =>
      checkSpend(
        spendOnBothKeys(2_500_000n, destination, { mint, fee: charged }),
        { ...expectedSpend, mint: mint.toBase58(), feeRaw: shown }
      );

    it("accepts exactly the one shown, in any token", () => {
      expect(check(212_766n, "212766")).toBeNull();
      expect(check(100_000n, "100000", dollars)).toBeNull();
    });

    it("refuses any other", () => {
      expect(check(212_767n, "212766")).not.toBeNull();
      expect(check(212_765n, "212766")).toBe("it charges a different fee");
      expect(check(212_766n, "0")).not.toBeNull();
    });

    it("refuses more than ten cents in dollars, even when shown", () => {
      expect(check(100_001n, "100001", dollars)).toBe(
        "it charges too much for a new recipient"
      );
    });
  });

  it("refuses another Account's vault", () => {
    const other = deriveAccountAddresses(12n).vault.toBase58();
    expect(
      checkSpend(spend(2_500_000n), { ...expectedSpend, vault: other })
    ).not.toBeNull();
  });

  it("refuses a settings change offered as a payment", () => {
    const { propose } = buildProvisionAccount({
      addresses,
      spendingLimitSeed: 1n,
      aboveLimitSeed: 2n,
      terms,
      primary,
      approval,
      proposer: primary,
      transactionIndex: 1n,
      timeLockSeconds: SETTINGS_TIME_LOCK_SECONDS,
    });
    expect(checkSpend(compile(propose), expectedSpend)).toContain(
      "it is not a payment"
    );
  });

  it("refuses a message it cannot account for", () => {
    const stray = SystemProgram.transfer({
      fromPubkey: feePayer,
      toPubkey: destination,
      lamports: 1,
    });
    expect(checkSpend(compile([stray]), expectedSpend)).not.toBeNull();
  });
});

describe("checkSettings", () => {
  const provisioning = () =>
    compile(
      buildProvisionAccount({
        addresses,
        spendingLimitSeed: 1n,
        aboveLimitSeed: 2n,
        terms,
        primary,
        approval,
        proposer: primary,
        transactionIndex: 1n,
        timeLockSeconds: SETTINGS_TIME_LOCK_SECONDS,
      }).propose
    );

  it("accepts setting the Account up", () => {
    expect(
      checkSettings(provisioning(), {
        vault,
        signers: keys,
        policyCreates: 2,
        setTimeLockSeconds: SETTINGS_TIME_LOCK_SECONDS,
      })
    ).toBeNull();
  });

  it("refuses a different time lock than the one expected", () => {
    expect(
      checkSettings(provisioning(), {
        vault,
        signers: keys,
        policyCreates: 2,
        setTimeLockSeconds: 60,
      })
    ).toBe("it changes how long a change waits");
  });

  it("refuses spending rules a change did not ask for", () => {
    expect(
      checkSettings(provisioning(), {
        vault,
        signers: keys,
        setTimeLockSeconds: SETTINGS_TIME_LOCK_SECONDS,
      })
    ).toBe("it sets up a spending rule that was not part of this change");
  });

  it("accepts the device rotation it was told about", () => {
    const replacement = Keypair.generate().publicKey;
    const tx = compile(
      buildRotateApprovalSigner({
        addresses,
        oldApproval: approval,
        newApproval: replacement,
        primary,
        aboveLimitSeed: 2n,
        proposer: primary,
        transactionIndex: 2n,
      }).propose
    );
    expect(
      checkSettings(tx, {
        vault,
        signers: { ...keys, approval: replacement.toBase58() },
        addSignerPermissions: ROLE_PERMISSIONS.approval,
        addSigners: [replacement.toBase58()],
        removeSigners: [approval.toBase58()],
        policyUpdates: 1,
      })
    ).toBeNull();
  });

  it("refuses a rotation to a key the step did not name", () => {
    const attacker = Keypair.generate().publicKey;
    const tx = compile(
      buildRotateApprovalSigner({
        addresses,
        oldApproval: approval,
        newApproval: attacker,
        primary,
        aboveLimitSeed: 2n,
        proposer: primary,
        transactionIndex: 2n,
      }).propose
    );
    const named = Keypair.generate().publicKey;
    expect(
      checkSettings(tx, {
        vault,
        signers: keys,
        addSignerPermissions: ROLE_PERMISSIONS.approval,
        addSigners: [named.toBase58()],
        removeSigners: [approval.toBase58()],
        policyUpdates: 1,
      })
    ).toBe("it adds a key that was not part of this change");
  });

  it("refuses a signer change riding on an unnamed budget of zero", () => {
    const replacement = Keypair.generate().publicKey;
    const tx = compile(
      buildRotateApprovalSigner({
        addresses,
        oldApproval: approval,
        newApproval: replacement,
        primary,
        aboveLimitSeed: 2n,
        proposer: primary,
        transactionIndex: 2n,
      }).propose
    );
    expect(
      checkSettings(tx, {
        vault,
        signers: keys,
        addSignerPermissions: ROLE_PERMISSIONS.approval,
      })
    ).toBe("it adds a key that was not part of this change");
  });

  it.each([
    ["with a spending limit", true],
    ["once the spending limit was removed", false],
  ])("accepts a passkey replacement %s", (_name, hasLimit) => {
    const replacement = Keypair.generate().publicKey;
    const tx = compile(
      buildRotatePrimarySigner({
        addresses,
        oldPrimary: primary,
        newPrimary: replacement,
        approval,
        signers: [
          { key: primary, permissions: { mask: ROLE_PERMISSIONS.primary } },
          { key: approval, permissions: { mask: ROLE_PERMISSIONS.approval } },
        ],
        spendingLimitSeed: 1n,
        currentLimit: hasLimit
          ? {
              ...terms,
              policy: spendingLimitPolicy,
              remainingInPeriod: terms.maxPerPeriod,
            }
          : null,
        aboveLimitSeed: 2n,
        proposer: approval,
        transactionIndex: 4n,
      }).propose
    );
    expect(
      checkSettings(tx, {
        vault,
        signers: { ...keys, primary: replacement.toBase58() },
        addSigners: [replacement.toBase58()],
        addSignerPermissions: ROLE_PERMISSIONS.primary,
        removeSigners: [primary.toBase58()],
        policyUpdates: 2,
        transactionIndex: "4",
      })
    ).toBeNull();
  });

  it("refuses a payment offered as a settings change", () => {
    expect(
      checkSettings(spend(2_500_000n), { vault, signers: keys })
    ).toContain("it is not a settings change");
  });
});

describe("checkSettings on a Spending Limit change", () => {
  const signers = [
    { key: primary, permissions: { mask: 7 } },
    { key: approval, permissions: { mask: 7 } },
  ];
  const currentLimit = {
    policy: spendingLimitPolicy,
    mint: USDC,
    maxPerUse: 100_000_000n,
    maxPerPeriod: 100_000_000n,
    remainingInPeriod: 40_000_000n,
    period: "Daily" as const,
    destinations: [],
  };

  const update = () =>
    compile(
      buildUpdateSpendingLimit({
        addresses,
        spendingLimitSeed: 1n,
        currentLimit,
        terms: {
          ...terms,
          maxPerUse: 250_000_000n,
          maxPerPeriod: 250_000_000n,
        },
        limitSigner: primary,
        signers,
        proposer: primary,
        transactionIndex: 3n,
      }).propose
    );

  const removal = () =>
    compile(
      buildRemoveSpendingLimit({
        addresses,
        spendingLimitSeed: 1n,
        currentLimit,
        signers,
        proposer: primary,
        transactionIndex: 3n,
      }).propose
    );

  it("accepts a change that rewrites the one spending rule", () => {
    expect(
      checkSettings(update(), { vault, signers: keys, policyUpdates: 1 })
    ).toBeNull();
  });

  it("accepts a removal the caller asked for", () => {
    expect(
      checkSettings(removal(), { vault, signers: keys, policyRemovals: 1 })
    ).toBeNull();
  });

  const creation = () =>
    compile(
      buildCreateSpendingLimitPolicy({
        addresses,
        policySeed: 1n,
        terms,
        limitSigner: primary,
        proposer: primary,
        transactionIndex: 3n,
      }).propose
    );

  it("accepts setting up the one spending rule an Account had none of", () => {
    expect(
      checkSettings(creation(), { vault, signers: keys, policyCreates: 1 })
    ).toBeNull();
  });

  it("refuses a creation offered as an amount change", () => {
    expect(
      checkSettings(creation(), { vault, signers: keys, policyUpdates: 1 })
    ).toBe("it sets up a spending rule that was not part of this change");
  });

  it("refuses an amount change offered as a creation", () => {
    expect(
      checkSettings(update(), { vault, signers: keys, policyCreates: 1 })
    ).toBe("it rewrites a spending rule that was not part of this change");
  });

  it("refuses a removal offered as an amount change", () => {
    // The budget a rewrite gets does not pay for taking a rule away, which is
    // the difference between a lower limit and no limit at all.
    expect(
      checkSettings(removal(), { vault, signers: keys, policyUpdates: 1 })
    ).toBe("it takes away a spending rule that was not part of this change");
  });

  it("refuses a rewrite offered as a removal", () => {
    expect(
      checkSettings(update(), { vault, signers: keys, policyRemovals: 1 })
    ).toBe("it rewrites a spending rule that was not part of this change");
  });

  it("refuses a removal the caller did not ask for at all", () => {
    expect(checkSettings(removal(), { vault, signers: keys })).not.toBeNull();
  });

  it("refuses an approval step for another Account", () => {
    const other = deriveAccountAddresses(12n).vault.toBase58();
    expect(
      checkSettings(update(), { vault: other, signers: keys, policyUpdates: 1 })
    ).not.toBeNull();
  });
});

describe("checkSettings on what a rule says", () => {
  const recovery = Keypair.generate().publicKey;
  const createLimitFor = (limitSigner: PublicKey) =>
    compile(
      buildCreateSpendingLimitPolicy({
        addresses,
        policySeed: 1n,
        terms,
        limitSigner,
        proposer: primary,
        transactionIndex: 3n,
      }).propose
    );

  it("refuses a spending rule that lets the recovery key spend", () => {
    expect(
      checkSettings(createLimitFor(recovery), {
        vault,
        signers: keys,
        policyCreates: 1,
      })
    ).toBe("it lets a key other than your passkey spend under the limit");
  });

  it("refuses an Account set up around a key this phone does not hold", () => {
    const planted = compile(
      buildProvisionAccount({
        addresses,
        spendingLimitSeed: 1n,
        aboveLimitSeed: 2n,
        terms,
        primary: recovery,
        approval,
        proposer: primary,
        transactionIndex: 1n,
        timeLockSeconds: SETTINGS_TIME_LOCK_SECONDS,
      }).propose
    );
    expect(
      checkSettings(planted, {
        vault,
        signers: keys,
        policyCreates: 2,
        setTimeLockSeconds: SETTINGS_TIME_LOCK_SECONDS,
      })
    ).not.toBeNull();
  });

  it("refuses an Account set up without its waiting period", () => {
    expect(
      checkSettings(createLimitFor(primary), {
        vault,
        signers: keys,
        policyCreates: 1,
        setTimeLockSeconds: SETTINGS_TIME_LOCK_SECONDS,
      })
    ).toBe("it does not set the waiting period this change is for");
  });

  const rotation = () =>
    compile(
      buildRotateApprovalSigner({
        addresses,
        oldApproval: approval,
        newApproval: recovery,
        primary,
        aboveLimitSeed: 2n,
        proposer: primary,
        transactionIndex: 2n,
      }).propose
    );

  it("refuses an unnamed removal of a key this phone holds", () => {
    expect(
      checkSettings(rotation(), {
        vault,
        signers: keys,
        maxAddSigners: 1,
        addSignerPermissions: ROLE_PERMISSIONS.approval,
        maxRemoveSigners: 1,
        policyUpdates: 1,
      })
    ).toBe("it removes a key this phone holds");
  });

  it("refuses a recovery key added with more than a vote", () => {
    expect(
      checkSettings(rotation(), {
        vault,
        signers: keys,
        maxAddSigners: 1,
        addSignerPermissions: ROLE_PERMISSIONS.recovery,
        maxRemoveSigners: 1,
        policyUpdates: 1,
      })
    ).toBe("it gives a new key more power than this change allows");
  });

  it("refuses a proposal at another index than the change", () => {
    expect(
      checkSettings(createLimitFor(primary), {
        vault,
        signers: keys,
        policyCreates: 1,
        transactionIndex: "4",
      })
    ).toBe("it is a different change");
  });

  const approve = (index: bigint) =>
    compile([
      buildApproveSettingsChange({
        addresses,
        transactionIndex: index,
        signer: primary,
      }),
    ]);

  it("accepts a vote on the change it was told about", () => {
    expect(
      checkSettings(approve(4n), {
        vault,
        signers: keys,
        transactionIndex: "4",
      })
    ).toBeNull();
  });

  it("refuses a vote on another change", () => {
    expect(
      checkSettings(approve(5n), {
        vault,
        signers: keys,
        transactionIndex: "4",
      })
    ).toBe("it approves a different change");
  });
});

describe("checkPayment", () => {
  const expectedPayment = {
    vault,
    mint: USDC.toBase58(),
    amountRaw: "2500000",
    payoutWallet: destination.toBase58(),
  };

  it("accepts the amount on the card", () => {
    expect(checkPayment(spend(2_500_000n), expectedPayment)).toBeNull();
  });

  it("refuses a payment to a wallet the store did not publish", () => {
    const elsewhere = Keypair.generate().publicKey;
    expect(checkPayment(spend(2_500_000n, elsewhere), expectedPayment)).toBe(
      "it pays someone other than the store"
    );
  });

  it("refuses a different amount", () => {
    expect(checkPayment(spend(900_000_000n), expectedPayment)).toBe(
      "it sends a different amount"
    );
  });

  it("refuses a settings change offered as a payment", () => {
    expect(
      checkPayment(
        compile([
          buildApproveSettingsChange({
            addresses,
            transactionIndex: 4n,
            signer: primary,
          }),
        ]),
        expectedPayment
      )
    ).toContain("it is not a payment");
  });
});

describe("checkRejection", () => {
  const reject = (index: bigint) =>
    compile([
      buildRejectSettingsChange({
        addresses,
        transactionIndex: index,
        signer: primary,
      }),
    ]);

  it("accepts a rejection of the change on screen", () => {
    expect(
      checkRejection(reject(4n), { vault, transactionIndex: "4" })
    ).toBeNull();
  });

  it("refuses an approval offered as a rejection", () => {
    const approve = compile([
      buildApproveSettingsChange({
        addresses,
        transactionIndex: 4n,
        signer: primary,
      }),
    ]);
    expect(checkRejection(approve, { vault, transactionIndex: "4" })).toBe(
      "it does more than reject the change"
    );
  });

  it("accepts cancelling an approved change from both phone keys", () => {
    const cancel = compile(
      [approval, primary].map((signer) =>
        buildCancelSettingsChange({ addresses, transactionIndex: 4n, signer })
      )
    );
    expect(checkRejection(cancel, { vault, transactionIndex: "4" })).toBeNull();
  });

  it("refuses a cancel of another change", () => {
    const cancel = compile([
      buildCancelSettingsChange({
        addresses,
        transactionIndex: 5n,
        signer: primary,
      }),
    ]);
    expect(
      checkRejection(cancel, { vault, transactionIndex: "4" })
    ).not.toBeNull();
  });

  it("refuses a rejection of another change", () => {
    expect(checkRejection(reject(5n), { vault, transactionIndex: "4" })).toBe(
      "it approves a different change"
    );
  });

  it("refuses when no change on screen is named", () => {
    const unnamed = { vault, transactionIndex: undefined as unknown as string };
    expect(checkRejection(reject(4n), unnamed)).toBe(
      "it rejects a change that was not shown"
    );
  });
});

describe("checkStopsWaiting", () => {
  const stop = (
    indexes: bigint[],
    { signer = approval, build = buildCancelSettingsChange } = {}
  ) =>
    compile(
      indexes.map((transactionIndex) =>
        build({ addresses, transactionIndex, signer })
      )
    );
  const expected = { vault, approval: keys.approval };
  const onChain = (
    transactionIndex: bigint,
    actions: StagedSettingsChange["actions"] = [
      { kind: "policy-remove", policy: spendingLimitPolicy },
    ]
  ): StagedSettingsChange => ({
    settings: addresses.settings,
    proposal: deriveProposalAddress(addresses.settings, transactionIndex),
    transactionIndex,
    actions,
  });

  it("accepts this phone's vote to stop waiting spending rule changes", () => {
    expect(
      checkStopsWaiting(stop([6n, 7n]), expected, [onChain(6n), onChain(7n)])
    ).toBeNull();
    expect(
      checkStopsWaiting(
        stop([7n], { build: buildRejectSettingsChange }),
        expected,
        [onChain(7n)]
      )
    ).toBeNull();
  });

  it("refuses stopping a change to the keys", () => {
    const addKey = onChain(7n, [
      { kind: "policy-remove", policy: spendingLimitPolicy },
      {
        kind: "add-signer",
        key: destination,
        permissions: ROLE_PERMISSIONS.primary,
      },
    ]);
    expect(
      checkStopsWaiting(stop([6n, 7n]), expected, [onChain(6n), addKey])
    ).toBe("it stops a change to more than a spending rule");
  });

  it("refuses stopping a change it could not read", () => {
    for (const staged of [[], [null], [onChain(6n)]]) {
      expect(checkStopsWaiting(stop([7n]), expected, staged)).toBe(
        "a change it stops could not be read"
      );
    }
  });

  it("refuses another key's vote", () => {
    expect(
      checkStopsWaiting(stop([7n], { signer: primary }), expected, [
        onChain(7n),
      ])
    ).toBe("it is signed by a key this phone does not hold");
  });

  it("refuses an approval or an execute in its place", () => {
    for (const build of [
      buildApproveSettingsChange,
      buildExecuteSettingsChange,
    ]) {
      expect(
        checkStopsWaiting(stop([7n], { build }), expected, [onChain(7n)])
      ).toBe("it does more than stop the changes that are waiting");
    }
  });

  it("is never taken for a settings change, or a rejection of several", () => {
    expect(
      checkSettings(stop([8n, 9n]), {
        vault,
        signers: keys,
        transactionIndex: "8",
      })
    ).toBe("it is not a settings change (stop-changes)");
    expect(
      checkRejection(stop([8n, 9n]), { vault, transactionIndex: "8" })
    ).toBe("it is not a rejection (stop-changes)");
  });
});

describe("checkTransfer", () => {
  const owner = Keypair.generate().publicKey;
  const transfer = (to: PublicKey, amount: bigint) => {
    const data = Buffer.alloc(10);
    data[0] = 12;
    data.writeBigUInt64LE(amount, 1);
    data[9] = 6;
    return compile([
      new TransactionInstruction({
        programId: TOKEN_PROGRAM_ID,
        keys: [
          {
            pubkey: associatedTokenAddress(owner, USDC, TOKEN_PROGRAM_ID),
            isSigner: false,
            isWritable: true,
          },
          { pubkey: USDC, isSigner: false, isWritable: false },
          {
            pubkey: associatedTokenAddress(to, USDC, TOKEN_PROGRAM_ID),
            isSigner: false,
            isWritable: true,
          },
          { pubkey: owner, isSigner: true, isWritable: false },
        ],
        data,
      }),
    ]);
  };
  const expectedSweep = {
    source: owner.toBase58(),
    destination: vault,
    mint: USDC.toBase58(),
    amountRaw: "2500000",
  };

  it("accepts a sweep into the Account", () => {
    expect(
      checkTransfer(transfer(addresses.vault, 2_500_000n), expectedSweep)
    ).toBeNull();
  });

  it("refuses a sweep to anyone else", () => {
    expect(
      checkTransfer(transfer(destination, 2_500_000n), expectedSweep)
    ).toBe("it pays someone else");
  });

  it("refuses a different amount", () => {
    expect(checkTransfer(transfer(addresses.vault, 1n), expectedSweep)).toBe(
      "it sends a different amount"
    );
  });
});

describe("checkProvisioning", () => {
  const guard = Keypair.generate().publicKey;
  const settlementOwner = Keypair.generate().publicKey;
  const rule = {
    guard: guard.toBase58(),
    settlementOwner: settlementOwner.toBase58(),
    usdcMint: USDC.toBase58(),
  };
  const checkoutTerms = (owner = settlementOwner, mint = USDC) => ({
    settlementMint: mint,
    settlementAccount: associatedTokenAddress(owner, mint, TOKEN_PROGRAM_ID),
    vaultSettlementAccount: associatedTokenAddress(
      addresses.vault,
      mint,
      TOKEN_PROGRAM_ID
    ),
  });
  const provision = (checkout?: {
    guard?: PublicKey;
    owner?: PublicKey;
    seed?: bigint;
  }) =>
    buildProvisionAccount({
      addresses,
      spendingLimitSeed: 1n,
      aboveLimitSeed: 2n,
      terms,
      primary,
      approval,
      proposer: primary,
      rentPayer: feePayer,
      transactionIndex: 1n,
      timeLockSeconds: SETTINGS_TIME_LOCK_SECONDS,
      checkoutSwap: checkout
        ? {
            seed: checkout.seed ?? 3n,
            guard: checkout.guard ?? guard,
            terms: checkoutTerms(checkout.owner),
          }
        : undefined,
    });
  const heap = ComputeBudgetProgram.requestHeapFrame({ bytes: 256 * 1024 });
  const price = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 });
  const write = (checkout?: Parameters<typeof provision>[0]) =>
    compile([provision(checkout).propose[0]!]);

  it("refuses the oversized priced write before signing", () => {
    const priced = compile([price, provision({}).propose[0]!]);
    expect(checkProvisioning(priced, expected)).toContain(
      "1232-byte packet limit"
    );
  });
  const rest = (index = 1n) => {
    const { propose, policies } = provision({});
    return compile([
      price,
      heap,
      propose[1]!,
      ...[primary, approval].map((signer) =>
        buildApproveSettingsChange({
          addresses,
          transactionIndex: index,
          signer,
        })
      ),
      buildExecuteSettingsChange({
        addresses,
        transactionIndex: index,
        signer: primary,
        rentPayer: feePayer,
        policies,
      }),
    ]);
  };
  const expected = {
    vault,
    signers: keys,
    setTimeLockSeconds: SETTINGS_TIME_LOCK_SECONDS,
    checkoutSwap: rule,
    transactionIndex: "1",
  };

  it("accepts the one-piece setup without the checkout rule, as before", () => {
    expect(
      checkProvisioning(compile(provision().propose), {
        ...expected,
        checkoutSwap: null,
        transactionIndex: undefined,
      })
    ).toBeNull();
  });

  it("accepts the change written alone with the checkout rule", () => {
    expect(checkProvisioning(write({}), expected)).toBeNull();
  });

  it("accepts the written change's proposal, approvals and execute", () => {
    expect(checkProvisioning(rest(), expected)).toBeNull();
  });

  it("refuses the checkout rule when this build was not configured for it", () => {
    expect(
      checkProvisioning(write({}), { ...expected, checkoutSwap: null })
    ).toBe("it sets up a checkout rule that was not part of this change");
  });

  it("refuses a checkout rule naming another co-signer", () => {
    expect(
      checkProvisioning(
        write({ guard: Keypair.generate().publicKey }),
        expected
      )
    ).toBe(
      "it lets a key other than Prydd's checkout key pay with your passkey"
    );
  });

  it("refuses a checkout rule paying someone other than Prydd", () => {
    expect(
      checkProvisioning(
        write({ owner: Keypair.generate().publicKey }),
        expected
      )
    ).toBe("it lets a checkout pay someone other than Prydd");
  });

  it("refuses a checkout rule at another seed", () => {
    expect(checkProvisioning(write({ seed: 4n }), expected)).toBe(
      "it puts the checkout rule in a different place"
    );
  });

  it("refuses the checkout rule without the two spending rules", () => {
    const { propose } = buildAddCheckoutSwapPolicy({
      addresses,
      seed: 3n,
      guard,
      terms: checkoutTerms(),
      primary,
      proposer: primary,
      rentPayer: feePayer,
      transactionIndex: 1n,
    });
    expect(checkProvisioning(compile([propose[0]!]), expected)).toBe(
      "it does not set the waiting period this change is for"
    );
  });

  it("refuses a written change read at an index it does not live at", () => {
    expect(
      checkProvisioning(write({}), { ...expected, transactionIndex: "2" })
    ).not.toBeNull();
  });

  it("refuses a written change when no index is given", () => {
    expect(
      checkProvisioning(write({}), { ...expected, transactionIndex: undefined })
    ).not.toBeNull();
  });

  it("refuses the second piece for a change at another index", () => {
    expect(
      checkProvisioning(rest(), { ...expected, transactionIndex: "2" })
    ).toBe("it approves a different change");
  });

  it("refuses a second piece that rejects", () => {
    const { propose } = provision({});
    const tx = compile([
      propose[1]!,
      buildRejectSettingsChange({
        addresses,
        transactionIndex: 1n,
        signer: primary,
      }),
    ]);
    expect(checkProvisioning(tx, expected)).toBe(
      "it carries a vote that is not this account's"
    );
  });

  it("refuses a proposal for one change beside approvals of another", () => {
    const other = buildProvisionAccount({
      addresses,
      spendingLimitSeed: 1n,
      aboveLimitSeed: 2n,
      terms,
      primary,
      approval,
      proposer: primary,
      rentPayer: feePayer,
      transactionIndex: 2n,
      timeLockSeconds: SETTINGS_TIME_LOCK_SECONDS,
    }).propose[1]!;
    const tx = compile([
      other,
      buildApproveSettingsChange({
        addresses,
        transactionIndex: 1n,
        signer: primary,
      }),
    ]);
    expect(
      checkProvisioning(tx, { ...expected, transactionIndex: undefined })
    ).toBe("it proposes a different change than it approves");
  });

  it("refuses a payment offered as a setup step", () => {
    expect(checkProvisioning(spend(1n), expected)).not.toBeNull();
  });
});

describe("checkoutSwapConfig", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("is null until both keys are configured", () => {
    process.env.EXPO_PUBLIC_CHECKOUT_GUARD_ADDRESS = primary.toBase58();
    process.env.EXPO_PUBLIC_CHECKOUT_SETTLEMENT_OWNER = "";
    expect(checkoutSwapConfig()).toBeNull();
  });

  it("is null for a key that is not an address", () => {
    process.env.EXPO_PUBLIC_CHECKOUT_GUARD_ADDRESS = "not-a-key";
    process.env.EXPO_PUBLIC_CHECKOUT_SETTLEMENT_OWNER = approval.toBase58();
    expect(checkoutSwapConfig()).toBeNull();
  });

  it("reads both keys and this build's USDC", () => {
    process.env.EXPO_PUBLIC_CHECKOUT_GUARD_ADDRESS = primary.toBase58();
    process.env.EXPO_PUBLIC_CHECKOUT_SETTLEMENT_OWNER = approval.toBase58();
    expect(checkoutSwapConfig()).toMatchObject({
      guard: primary.toBase58(),
      settlementOwner: approval.toBase58(),
    });
  });
});

describe("checkSettings on a passkey replacement that moves the checkout rule", () => {
  const guard = Keypair.generate().publicKey;
  const settlementOwner = Keypair.generate().publicKey;
  const newPrimary = Keypair.generate().publicKey;
  const rule = {
    guard: guard.toBase58(),
    settlementOwner: settlementOwner.toBase58(),
    usdcMint: USDC.toBase58(),
  };
  const signers = { primary: newPrimary.toBase58(), approval: keys.approval };
  const moveOf = (
    over: {
      guard?: PublicKey;
      owner?: PublicKey;
      primary?: PublicKey;
      seed?: bigint;
    } = {}
  ) =>
    buildMoveCheckoutSwapPolicy({
      addresses,
      seed: over.seed ?? 3n,
      guard: over.guard ?? guard,
      terms: {
        settlementMint: USDC,
        settlementAccount: associatedTokenAddress(
          over.owner ?? settlementOwner,
          USDC,
          TOKEN_PROGRAM_ID
        ),
        vaultSettlementAccount: associatedTokenAddress(
          addresses.vault,
          USDC,
          TOKEN_PROGRAM_ID
        ),
      },
      newPrimary: over.primary ?? newPrimary,
      proposer: approval,
      rentPayer: feePayer,
      transactionIndex: 8n,
    }).propose;
  const staged = (instructions = moveOf()) => {
    const described = describeTransaction(compile(instructions), {
      addresses,
    });
    if (described.kind !== "settings") throw new Error("not a change");
    return {
      settings: addresses.settings,
      proposal: deriveProposalAddress(addresses.settings, 8n),
      transactionIndex: 8n,
      actions: described.actions,
    };
  };
  const propose = (instructions = moveOf()) =>
    compile([
      ...instructions,
      buildApproveSettingsChange({
        addresses,
        transactionIndex: 8n,
        signer: approval,
      }),
    ]);
  const heldAt = (seed: bigint) => ({
    policy: derivePolicyAddress(addresses.settings, seed),
    settings: addresses.settings,
  });
  const moving = {
    vault,
    signers,
    transactionIndex: "8",
    checkoutSwapMove: rule,
    heldCheckoutRule: heldAt(3n),
  };
  const execute = (indexes = [8n, 9n]) =>
    compile(
      indexes.map((transactionIndex) =>
        buildExecuteSettingsChange({
          addresses,
          transactionIndex,
          signer: approval,
          rentPayer: feePayer,
        })
      )
    );
  const landing = (move = staged()) => ({
    vault,
    signers,
    transactionIndex: "9",
    checkoutSwapMove: rule,
    heldCheckoutRule: heldAt(3n),
    pairedMove: { transactionIndex: "8", staged: move },
  });

  it("accepts the move to the new passkey beside Prydd's guard", () => {
    expect(checkSettings(propose(), moving)).toBeNull();
  });

  it.each([5n, 40n])(
    "accepts the move where turning it on later put the rule, seed %s",
    (seed) => {
      const at = { ...moving, heldCheckoutRule: heldAt(seed) };
      expect(checkSettings(propose(moveOf({ seed })), at)).toBeNull();
    }
  );

  it("refuses a move over anything the chain does not hold as the checkout rule", () => {
    const reason = "it rewrites a rule that is not the checkout rule";
    const elsewhere = { ...heldAt(3n), settings: destination };
    for (const heldCheckoutRule of [null, undefined, heldAt(4n), elsewhere]) {
      expect(checkSettings(propose(), { ...moving, heldCheckoutRule })).toBe(
        reason
      );
      expect(checkSettings(execute(), { ...landing(), heldCheckoutRule })).toBe(
        reason
      );
    }
  });

  it("refuses the move when this build was not configured for it", () => {
    expect(
      checkSettings(propose(), { ...moving, checkoutSwapMove: undefined })
    ).toBe("it rewrites a checkout rule that was not part of this change");
  });

  it("refuses a move to another co-signer or that keeps a different passkey", () => {
    const reason =
      "it lets a key other than Prydd's checkout key pay with your passkey";
    expect(
      checkSettings(
        propose(moveOf({ guard: Keypair.generate().publicKey })),
        moving
      )
    ).toBe(reason);
    expect(checkSettings(propose(moveOf({ primary })), moving)).toBe(reason);
  });

  it("refuses a move that pays someone other than Prydd", () => {
    expect(
      checkSettings(
        propose(moveOf({ owner: Keypair.generate().publicKey })),
        moving
      )
    ).toBe("it lets a checkout pay someone other than Prydd");
  });

  it("accepts the move and the replacement landing together, move first", () => {
    expect(checkSettings(execute(), landing())).toBeNull();
  });

  it("refuses landing two changes when only one was asked for", () => {
    expect(
      checkSettings(execute(), {
        vault,
        signers,
        transactionIndex: "9",
      })
    ).toBe("it lands a change that was not part of this request");
  });

  it("refuses landing them in the other order", () => {
    expect(checkSettings(execute([9n, 8n]), landing())).toBe(
      "it lands a different change"
    );
  });

  it("refuses landing a change that is not the move beside the replacement", () => {
    expect(checkSettings(execute(), landing(null as never))).toBe(
      "the change it lands beside this one could not be read"
    );
    expect(
      checkSettings(
        execute(),
        landing(staged(moveOf({ guard: Keypair.generate().publicKey })))
      )
    ).toBe(
      "it lets a key other than Prydd's checkout key pay with your passkey"
    );
    const removal = buildRemoveSpendingLimit({
      addresses,
      spendingLimitSeed: 1n,
      currentLimit: {
        policy: spendingLimitPolicy,
        mint: USDC,
        maxPerUse: 1n,
        maxPerPeriod: 1n,
        remainingInPeriod: 1n,
        period: "Daily",
        destinations: [],
      },
      signers: [{ key: approval, permissions: { mask: 7 } }],
      proposer: approval,
      transactionIndex: 8n,
    }).propose;
    expect(checkSettings(execute(), landing(staged(removal)))).toBe(
      "it lands a change that was not part of this request"
    );
  });
});
