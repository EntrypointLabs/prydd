import {
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  associatedTokenAddress,
  buildCloseNonce,
  buildSpend,
  deriveAccountAddresses,
  derivePolicyAddress,
  TOKEN_PROGRAM_ID,
  wrapWithNonce,
} from "@prydd/smart-account";

import {
  checkNonceClose,
  checkPayment,
  checkScheduledBatch,
  checkScheduledRun,
  checkSpend,
} from "@/utils/verifyTransaction";

const USDC = new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
const addresses = deriveAccountAddresses(11n);
const vault = addresses.vault.toBase58();
const feePayer = Keypair.generate().publicKey;
const primary = Keypair.generate().publicKey;
const approval = Keypair.generate().publicKey;
const stranger = Keypair.generate().publicKey;
const destination = Keypair.generate().publicKey;
const nonce = Keypair.generate().publicKey;
const NONCE_VALUE = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";

function compile(
  instructions: TransactionInstruction[],
  payer = feePayer
): string {
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: NONCE_VALUE,
    instructions,
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(message).serialize()).toString(
    "base64"
  );
}

function spend(amount: bigint, fee: bigint) {
  return buildSpend({
    addresses,
    request: { mint: USDC, amount, destination },
    route: {
      kind: "two-signature",
      reason: "in-app",
      policy: derivePolicyAddress(addresses.settings, 2n),
    },
    signers: [primary, approval],
    decimals: 6,
    tokenProgram: TOKEN_PROGRAM_ID,
    fee: { destination: feePayer, amount: fee },
  });
}

function scheduledRun(
  amount = 100_000_000n,
  fee = 500_000n,
  authority = primary,
  on = nonce
): string {
  return compile(
    wrapWithNonce({
      nonce: on,
      authority,
      reclaimer: feePayer,
      inner: [spend(amount, fee)],
    })
  );
}

const expected = {
  vault,
  destination: destination.toBase58(),
  mint: USDC.toBase58(),
  amountRaw: "100000000",
  feeRaw: "500000",
  primarySigner: primary.toBase58(),
  feePayer: feePayer.toBase58(),
};

describe("checkScheduledRun", () => {
  it("refuses a run whose fee goes to anyone but Prydd", () => {
    expect(
      checkScheduledRun(scheduledRun(), {
        ...expected,
        feePayer: stranger.toBase58(),
      })
    ).toBe("it pays the fee to someone else");
  });

  it("accepts the payment that was reviewed, on a nonce the primary holds", () => {
    expect(checkScheduledRun(scheduledRun(), expected)).toBeNull();
  });

  it("refuses a different amount", () => {
    expect(checkScheduledRun(scheduledRun(200_000_000n), expected)).toBe(
      "it sends a different amount"
    );
  });

  it("refuses a fee other than the one shown", () => {
    expect(
      checkScheduledRun(scheduledRun(100_000_000n, 400_000n), expected)
    ).toBe("it charges a different fee");
  });

  it("refuses a fee above 0.5% of the payment", () => {
    expect(
      checkScheduledRun(scheduledRun(100_000_000n, 600_000n), {
        ...expected,
        feeRaw: "600000",
      })
    ).not.toBeNull();
  });

  it("refuses a nonce only someone else could cancel", () => {
    expect(
      checkScheduledRun(
        scheduledRun(100_000_000n, 500_000n, stranger),
        expected
      )
    ).not.toBeNull();
  });

  it("refuses a payment that is not held on a nonce", () => {
    expect(
      checkScheduledRun(compile([spend(100_000_000n, 500_000n)]), expected)
    ).toBe("it is not a scheduled payment");
  });
});

describe("checkSpend", () => {
  it("refuses a send that could be broadcast at any later time", () => {
    expect(
      checkSpend(scheduledRun(100_000_000n, 0n), {
        vault,
        destination: destination.toBase58(),
        mint: USDC.toBase58(),
        amountRaw: "100000000",
      })
    ).not.toBeNull();
  });
});

describe("checkPayment", () => {
  it("refuses a checkout payment that could be broadcast at any later time", () => {
    const payment = buildSpend({
      addresses,
      request: {
        mint: USDC,
        amount: 100_000_000n,
        destination,
        destinationTokenAccount: associatedTokenAddress(
          destination,
          USDC,
          TOKEN_PROGRAM_ID
        ),
      },
      route: {
        kind: "two-signature",
        reason: "in-app",
        policy: derivePolicyAddress(addresses.settings, 2n),
      },
      signers: [primary, approval],
      decimals: 6,
      tokenProgram: TOKEN_PROGRAM_ID,
    });
    const reviewed = {
      vault,
      mint: USDC.toBase58(),
      amountRaw: "100000000",
      payoutWallet: destination.toBase58(),
    };
    expect(checkPayment(compile([payment]), reviewed)).toBeNull();
    expect(
      checkPayment(
        compile(
          wrapWithNonce({
            nonce,
            authority: primary,
            reclaimer: feePayer,
            inner: [payment],
          })
        ),
        reviewed
      )
    ).toBe("it could be sent at any later time");
  });
});

describe("checkNonceClose", () => {
  const closing = {
    primarySigner: primary.toBase58(),
    feePayer: feePayer.toBase58(),
  };
  const close = (to: PublicKey, authority = primary, payer = feePayer) =>
    compile(
      [buildCloseNonce({ nonce, authority, to, lamports: 1_447_680 })],
      payer
    );

  it("accepts the primary closing a nonce into Prydd's fee payer", () => {
    expect(checkNonceClose(close(feePayer), vault, closing)).toBe(null);
  });

  it("refuses a close that pays anyone else", () => {
    expect(checkNonceClose(close(stranger), vault, closing)).not.toBeNull();
  });

  it("refuses a stranger who pays for the close and keeps the rent", () => {
    const theirs = close(stranger, primary, stranger);
    expect(checkNonceClose(theirs, vault, closing)).toBe(
      "it returns the rent to someone else"
    );
    expect(
      checkNonceClose(theirs, vault, { ...closing, feePayer: null })
    ).toBeNull();
  });

  it("refuses a close signed for another key", () => {
    expect(checkNonceClose(close(feePayer, stranger), vault, closing)).toBe(
      "it is signed for someone else"
    );
  });
});

describe("checkScheduledBatch", () => {
  const run = (id: string, on = Keypair.generate().publicKey) => ({
    id,
    unsignedTxBase64: scheduledRun(100_000_000n, 500_000n, primary, on),
  });

  it("accepts exactly the number of payments reviewed", () => {
    const batch = [run("a"), run("b"), run("c")];
    expect(checkScheduledBatch(batch, 3, expected)).toBeNull();
    expect(checkScheduledBatch(batch, 2, expected)).toMatch(/3 payments/);
    expect(checkScheduledBatch(batch, 4, expected)).toMatch(/3 payments/);
  });

  it("refuses the same payment twice", () => {
    expect(checkScheduledBatch([run("a"), run("a")], 2, expected)).toMatch(
      /twice/
    );
    expect(
      checkScheduledBatch([run("a", nonce), run("b", nonce)], 2, expected)
    ).toMatch(/twice/);
  });

  it("refuses a batch with one wrong payment in it", () => {
    const wrong = { id: "b", unsignedTxBase64: scheduledRun(200_000_000n) };
    expect(checkScheduledBatch([run("a"), wrong], 2, expected)).not.toBeNull();
  });
});
