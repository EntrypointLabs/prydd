import { Buffer } from "buffer";
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
} from "@solana/web3.js";
import { instructions } from "@sqds/smart-account";

import {
  buildApproveGroupPayment,
  buildCloseGroupPayment,
  buildDeclineGroupPayment,
  buildProposeGroupPayment,
  deriveGroupPolicies,
  groupPaymentMessage,
  groupPaymentTransfers,
} from "./group.js";
import { deriveVaultAddress } from "./describe.js";
import { readTransaction } from "./packet.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID } from "./programs.js";
import { associatedTokenAddress, buildSpend } from "./spend.js";
import type { AccountAddresses } from "./types.js";

const SQUADS_PROGRAM_ID = new PublicKey(
  "SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG",
);

interface GroupCheckBase {
  feePayer: PublicKey;
  /** This member's primary signer, the only key the phone signs with here. */
  signer: PublicKey;
  /** The group's Settings, as the phone was told when it opened the group. */
  settings: PublicKey;
  /**
   * The member's own Account vault. A group the server names at the same
   * address would turn a group payment into a spend from the member's own
   * Account, so it is refused outright.
   */
  personalVault: PublicKey;
  memberCount: number;
}

interface GroupPaymentTerms {
  mint: PublicKey;
  tokenProgram: PublicKey;
  decimals: number;
  amount: bigint;
  /** The recipient's wallet, as shown to the member. */
  destination: PublicKey;
}

export type GroupCheck =
  | (GroupCheckBase & { kind: "setup" })
  | (GroupCheckBase &
      GroupPaymentTerms & { kind: "alone"; memberIndex: number })
  | (GroupCheckBase &
      GroupPaymentTerms & { kind: "propose"; transactionIndex: bigint })
  | (GroupCheckBase &
      GroupPaymentTerms & {
        kind: "approve";
        transactionIndex: bigint;
        /** What the proposal account on chain actually holds. */
        proposed: Uint8Array;
      })
  | (GroupCheckBase & { kind: "decline"; transactionIndex: bigint });

/**
 * Rebuilds every group transaction on the phone from terms it trusts and
 * refuses anything the server sent that differs by a byte. Returns null when
 * the message is exactly what the member is agreeing to.
 */
export function checkGroupMessage(
  wire: string,
  expected: GroupCheck,
): string | null {
  try {
    if (deriveVaultAddress(expected.settings).equals(expected.personalVault))
      return "This is not a group";
    if (expected.signer.equals(expected.feePayer))
      return "Unexpected fee payer";
    const tx = readTransaction(Buffer.from(wire, "base64"));
    if (!tx.message.staticAccountKeys[0]?.equals(expected.feePayer))
      return "Unexpected fee payer";
    const decoded = TransactionMessage.decompile(tx.message);
    const { budget, rest } = splitBudget(decoded.instructions);
    if (!budget) return "Unexpected compute budget";

    if (expected.kind === "setup") return checkSetup(rest, expected);

    const addresses: AccountAddresses = {
      settings: expected.settings,
      vault: deriveVaultAddress(expected.settings),
    };
    const policies = deriveGroupPolicies(
      expected.settings,
      expected.memberCount,
    );
    const candidates = expectedInstructions(expected, addresses, policies);
    if (typeof candidates === "string") return candidates;

    const actual = Buffer.from(tx.message.serialize());
    for (const wanted of candidates) {
      const rebuilt = new TransactionMessage({
        payerKey: expected.feePayer,
        recentBlockhash: tx.message.recentBlockhash,
        instructions: [...budget, ...wanted],
      }).compileToV0Message();
      if (actual.equals(Buffer.from(rebuilt.serialize()))) return null;
    }
    return "Group transaction differs from what you approved";
  } catch {
    return "Group transaction could not be verified";
  }
}

function expectedInstructions(
  expected: Exclude<GroupCheck, { kind: "setup" }>,
  addresses: AccountAddresses,
  policies: ReturnType<typeof deriveGroupPolicies>,
): TransactionInstruction[][] | string {
  if (expected.kind === "decline") {
    const decline = buildDeclineGroupPayment({
      policy: policies.shared,
      transactionIndex: expected.transactionIndex,
      signer: expected.signer,
    });
    // A decline that settles the payment also closes it, and its rent goes
    // back to whoever paid it, never anywhere else.
    return [
      [decline],
      [
        decline,
        buildCloseGroupPayment({
          policy: policies.shared,
          transactionIndex: expected.transactionIndex,
          rentCollector: expected.feePayer,
        }),
      ],
    ];
  }

  const transfers = groupPaymentTransfers({ addresses, ...expected });

  if (expected.kind === "approve") {
    if (
      !Buffer.from(expected.proposed).equals(
        Buffer.from(groupPaymentMessage(addresses, transfers)),
      )
    )
      return "The payment waiting for approval is not the one shown";
    return [
      [
        ...buildApproveGroupPayment({
          addresses,
          policy: policies.shared,
          transactionIndex: expected.transactionIndex,
          approver: expected.signer,
          transfers,
        }),
        buildCloseGroupPayment({
          policy: policies.shared,
          transactionIndex: expected.transactionIndex,
          rentCollector: expected.feePayer,
        }),
      ],
    ];
  }

  const payment =
    expected.kind === "alone"
      ? (() => {
          const policy = policies.limits[expected.memberIndex];
          if (!policy) return null;
          return [
            buildSpend({
              addresses,
              request: {
                mint: expected.mint,
                amount: expected.amount,
                destination: expected.destination,
              },
              route: { kind: "spending-limit", policy },
              signers: [expected.signer],
              decimals: expected.decimals,
              tokenProgram: expected.tokenProgram,
            }),
          ];
        })()
      : buildProposeGroupPayment({
          addresses,
          policy: policies.shared,
          transactionIndex: expected.transactionIndex,
          proposer: expected.signer,
          rentPayer: expected.feePayer,
          transfers,
        });
  if (!payment) return "Unknown group member";
  const open = openTokenAccount(expected);
  return [payment, [open, ...payment]];
}

/**
 * Provisioning steps are settings changes the creator signs alone. Each must
 * act on this group's Settings with this member as the only signer, and the
 * server pays for everything.
 */
function checkSetup(
  rest: TransactionInstruction[],
  expected: GroupCheckBase,
): string | null {
  const discriminator = instructions
    .executeSettingsTransactionSync({
      settingsPda: expected.settings,
      signers: [expected.signer],
      actions: [],
      feePayer: expected.feePayer,
    })
    .data.subarray(0, 8);
  if (rest.length !== 1) return "Unexpected group setup";
  const ix = rest[0]!;
  if (
    !ix.programId.equals(SQUADS_PROGRAM_ID) ||
    !sameBytes(ix.data, discriminator, 8) ||
    !ix.keys[0]?.pubkey.equals(expected.settings) ||
    !ix.keys[1]?.pubkey.equals(expected.feePayer)
  )
    return "Unexpected group setup";
  const signers = ix.keys.filter((k) => k.isSigner);
  if (
    signers.some(
      (k) =>
        !k.pubkey.equals(expected.signer) &&
        !k.pubkey.equals(expected.feePayer),
    )
  )
    return "Unexpected group setup";
  return null;
}

function openTokenAccount(terms: GroupPaymentTerms & { feePayer: PublicKey }) {
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: terms.feePayer, isSigner: true, isWritable: true },
      {
        pubkey: associatedTokenAddress(
          terms.destination,
          terms.mint,
          terms.tokenProgram,
        ),
        isSigner: false,
        isWritable: true,
      },
      { pubkey: terms.destination, isSigner: false, isWritable: false },
      { pubkey: terms.mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: terms.tokenProgram, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

/**
 * Leading compute budget instructions, each kind at most once, with the same
 * ceilings the Earn check applies. Anything after them is the group's.
 */
function splitBudget(all: TransactionInstruction[]): {
  budget: TransactionInstruction[] | null;
  rest: TransactionInstruction[];
} {
  const budget: TransactionInstruction[] = [];
  const kinds = new Set<number>();
  let i = 0;
  for (; i < all.length; i++) {
    const ix = all[i]!;
    if (!ix.programId.equals(ComputeBudgetProgram.programId)) break;
    const kind = ix.data[0]!;
    const bounded =
      ix.keys.length === 0 &&
      !kinds.has(kind) &&
      ((kind === 1 && ix.data.length === 5) ||
        (kind === 2 &&
          ix.data.length === 5 &&
          ix.data.readUInt32LE(1) <= 1_400_000) ||
        (kind === 3 &&
          ix.data.length === 9 &&
          ix.data.readBigUInt64LE(1) <= 1_000_000n));
    if (!bounded) return { budget: null, rest: [] };
    kinds.add(kind);
    budget.push(ix);
  }
  return { budget, rest: all.slice(i) };
}

// Hermes hands back a plain Uint8Array from Buffer#subarray, so a slice has
// no Buffer methods on the phone. Compare bytes by hand.
function sameBytes(a: Uint8Array, b: Uint8Array, length: number): boolean {
  if (a.length < length || b.length < length) return false;
  for (let i = 0; i < length; i++) if (a[i] !== b[i]) return false;
  return true;
}
