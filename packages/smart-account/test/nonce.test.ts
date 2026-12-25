import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { describe, expect, it } from "vitest";

import {
  buildAdvanceNonce,
  buildAuthorizeNonce,
  buildCloseNonce,
  buildSpend,
  decodeNonceInstruction,
  deriveAccountAddresses,
  derivePolicyAddress,
  describeTransaction,
  wrapWithNonce,
} from "../src/index.js";

const addresses = deriveAccountAddresses(7n);
const abovePolicy = derivePolicyAddress(addresses.settings, 2n);
const primary = Keypair.generate().publicKey;
const approval = Keypair.generate().publicKey;
const feePayer = Keypair.generate().publicKey;
const nonce = Keypair.generate().publicKey;
const destination = Keypair.generate().publicKey;
const context = {
  addresses: { vault: addresses.vault },
  aboveLimitPolicy: abovePolicy,
};

const spend = () =>
  buildSpend({
    addresses,
    request: { mint: PublicKey.default, amount: 5_000n, destination },
    route: { kind: "two-signature", reason: "in-app", policy: abovePolicy },
    signers: [primary, approval],
    decimals: 9,
  });

function wire(instructions: TransactionInstruction[]): string {
  const message = new TransactionMessage({
    payerKey: feePayer,
    recentBlockhash: Keypair.generate().publicKey.toBase58(),
    instructions,
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(message).serialize()).toString(
    "base64",
  );
}

describe("decodeNonceInstruction", () => {
  it("reads the three nonce instructions back", () => {
    const advance = buildAdvanceNonce({ nonce, authority: primary });
    expect(
      decodeNonceInstruction(
        advance.keys.map((k) => k.pubkey),
        advance.data,
      ),
    ).toMatchObject({ kind: "advance" });
    const handOver = buildAuthorizeNonce({
      nonce,
      authority: primary,
      newAuthority: feePayer,
    });
    const read = decodeNonceInstruction(
      handOver.keys.map((k) => k.pubkey),
      handOver.data,
    );
    expect(
      read?.kind === "authorize" && read.newAuthority.equals(feePayer),
    ).toBe(true);
    const close = buildCloseNonce({
      nonce,
      authority: primary,
      to: feePayer,
      lamports: 1_447_680,
    });
    expect(
      decodeNonceInstruction(
        close.keys.map((k) => k.pubkey),
        close.data,
      ),
    ).toMatchObject({ kind: "withdraw", lamports: 1_447_680n });
  });

  it("does not read a plain transfer as a nonce instruction", () => {
    const transfer = SystemProgram.transfer({
      fromPubkey: primary,
      toPubkey: destination,
      lamports: 1,
    });
    expect(
      decodeNonceInstruction(
        transfer.keys.map((k) => k.pubkey),
        transfer.data,
      ),
    ).toBeNull();
  });
});

describe("describeTransaction on a scheduled Spend", () => {
  it("reads the Spend and names the nonce it waits on", () => {
    const described = describeTransaction(
      wire(
        wrapWithNonce({
          nonce,
          authority: primary,
          reclaimer: feePayer,
          inner: [
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
            spend(),
          ],
        }),
      ),
      context,
    );
    expect(described.kind).toBe("spend");
    if (described.kind !== "spend") return;
    expect(described.amount).toBe(5_000n);
    expect(described.durableNonce?.account.equals(nonce)).toBe(true);
  });

  it("leaves an ordinary Spend without a nonce", () => {
    const described = describeTransaction(wire([spend()]), context);
    expect(described.kind === "spend" && described.durableNonce).toBe(
      undefined,
    );
  });

  it("refuses a nonce handed to anyone but the fee payer", () => {
    const stranger = Keypair.generate().publicKey;
    const described = describeTransaction(
      wire(
        wrapWithNonce({
          nonce,
          authority: primary,
          reclaimer: stranger,
          inner: [spend()],
        }),
      ),
      context,
    );
    expect(described.kind).toBe("unknown");
  });

  it("refuses an advance that is not the first instruction", () => {
    const described = describeTransaction(
      wire([
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
        buildAdvanceNonce({ nonce, authority: primary }),
        spend(),
        buildAuthorizeNonce({
          nonce,
          authority: primary,
          newAuthority: feePayer,
        }),
      ]),
      context,
    );
    expect(described.kind).toBe("unknown");
  });

  it("refuses a nonce advanced by a key that is not a signer of the Spend", () => {
    const other = Keypair.generate().publicKey;
    const described = describeTransaction(
      wire(
        wrapWithNonce({
          nonce,
          authority: other,
          reclaimer: feePayer,
          inner: [spend()],
        }),
      ),
      context,
    );
    expect(described.kind).toBe("unknown");
  });

  it("refuses a nonce around a plain transfer", () => {
    const described = describeTransaction(
      wire(
        wrapWithNonce({
          nonce,
          authority: primary,
          reclaimer: feePayer,
          inner: [
            SystemProgram.transfer({
              fromPubkey: primary,
              toPubkey: destination,
              lamports: 1,
            }),
          ],
        }),
      ),
      context,
    );
    expect(described.kind).toBe("unknown");
  });
});

describe("describeTransaction on a cancellation", () => {
  it("reads a close into the fee payer", () => {
    const described = describeTransaction(
      wire([
        buildCloseNonce({
          nonce,
          authority: primary,
          to: feePayer,
          lamports: 10,
        }),
      ]),
      context,
    );
    expect(described).toMatchObject({ kind: "close-nonce", lamports: 10n });
  });

  it("refuses a close into anyone else", () => {
    const described = describeTransaction(
      wire([
        buildCloseNonce({
          nonce,
          authority: primary,
          to: Keypair.generate().publicKey,
          lamports: 10,
        }),
      ]),
      context,
    );
    expect(described.kind).toBe("unknown");
  });
});
