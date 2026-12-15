/*
 * Can a second phone share an existing approval signer (S2)?
 *
 *   node --env-file=.env scripts/smoke-test-second-device-key.mjs
 *
 * Builds a throwaway sub-organization exactly as TurnkeyService enrols one
 * (delegated key + consumer-device root users, the approval-signer policies,
 * then the root quorum narrowed to the Consumer), with a locally generated
 * P-256 key standing in for the first phone's hardware key. Then:
 *
 *   1. The backend's delegated key tries to add a key to the Consumer's user.
 *      Must fail: the backend must never be able to enrol a Device Key.
 *   2. Phone A's key adds phone B's key to the same Turnkey user.
 *   3. Phone B's key signs a Solana transaction with the same wallet.
 *   4. Both keys try a transaction outside the program allowlist, to see
 *      whether the approval-signer policies bind a sole root user at all.
 *   5. Phone B removes phone A's key, and A can no longer sign.
 *
 * The sub-org is deleted at the end by whichever phone key still works.
 * Nothing is submitted to any chain: the transactions use a dummy blockhash.
 */
import { generateKeyPairSync } from "node:crypto";

import { serializePacket } from "@prydd/smart-account";
import { Turnkey } from "@turnkey/sdk-server";
import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";

const required = (name) => {
  const value = process.env[name];
  if (!value) {
    console.error(`\n${name} is not set. Run with --env-file=.env\n`);
    process.exit(1);
  }
  return value;
};

const organizationId = required("TURNKEY_ORGANIZATION_ID");
const apiBaseUrl = process.env.TURNKEY_API_BASE_URL ?? "https://api.turnkey.com";
const delegatedPublicKey = required("TURNKEY_DELEGATED_PUBLIC_KEY");
const delegatedPrivateKey = required("TURNKEY_DELEGATED_PRIVATE_KEY");

const client = (publicKey, privateKey, defaultOrganizationId) =>
  new Turnkey({
    apiBaseUrl,
    apiPublicKey: publicKey,
    apiPrivateKey: privateKey,
    defaultOrganizationId,
  }).apiClient();

const parent = client(
  required("TURNKEY_API_PUBLIC_KEY"),
  required("TURNKEY_API_PRIVATE_KEY"),
  organizationId,
);

/** A P-256 key in the hex shapes Turnkey's API key stamper takes. */
function phoneKey() {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" });
  const x = Buffer.from(jwk.x, "base64url");
  const y = Buffer.from(jwk.y, "base64url");
  const prefix = (y[y.length - 1] & 1) === 0 ? 0x02 : 0x03;
  return {
    publicKey: Buffer.concat([Buffer.from([prefix]), x]).toString("hex"),
    privateKey: Buffer.from(jwk.d, "base64url").toString("hex"),
  };
}

const SQUADS = "SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG";
const ALLOWLIST = [
  SQUADS,
  "11111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  "ComputeBudget111111111111111111111111111111",
];
const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

/** Mirrors buildApprovalSignerPolicies in src/turnkey/turnkey.policies.ts. */
function policies(consumerUserId) {
  const programs = ALLOWLIST.map((key) => `'${key}'`).join(", ");
  return [
    {
      policyName: "prydd-approval-allow-account-programs",
      effect: "EFFECT_ALLOW",
      consensus: `approvers.any(user, user.id == '${consumerUserId}')`,
      condition: `solana.tx.instructions.all(i, i.program_key in [${programs}])`,
      notes: "smoke test copy",
    },
    {
      policyName: "prydd-approval-deny-other-programs",
      effect: "EFFECT_DENY",
      consensus: "true",
      condition: `solana.tx.instructions.count() != solana.tx.instructions.filter(i, i.program_key in [${programs}]).count()`,
      notes: "smoke test copy",
    },
  ];
}

function unsignedTransaction(address, { outsideAllowlist = false } = {}) {
  const payer = new PublicKey(address);
  const instructions = [
    SystemProgram.transfer({ fromPubkey: payer, toPubkey: payer, lamports: 1 }),
  ];
  if (outsideAllowlist) {
    instructions.push(
      new TransactionInstruction({
        programId: new PublicKey(MEMO),
        keys: [],
        data: Buffer.from("smoke test"),
      }),
    );
  }
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: "11111111111111111111111111111111",
    instructions,
  }).compileToV0Message();
  return Buffer.from(serializePacket(new VersionedTransaction(message))).toString("hex");
}

const line = (text = "") => console.log(text);
const reason = (error) =>
  error instanceof Error ? error.message.split("\n")[0].slice(0, 240) : String(error);

async function attempt(label, run) {
  try {
    const value = await run();
    line(`   ${label}: OK`);
    return { ok: true, value };
  } catch (error) {
    line(`   ${label}: REFUSED (${reason(error)})`);
    return { ok: false, error };
  }
}

async function main() {
  line();
  line("Second Device Key smoke test");
  line("----------------------------");

  const phoneA = phoneKey();
  const phoneB = phoneKey();
  const results = {};

  line("0. Enrolling a throwaway sub-org the way TurnkeyService does...");
  const created = await parent.createSubOrganization({
    subOrganizationName: `second-device-smoke-test-${Date.now()}`,
    rootQuorumThreshold: 1,
    rootUsers: [
      {
        userName: "prydd-delegated",
        apiKeys: [
          {
            apiKeyName: "prydd-delegated-policy",
            publicKey: delegatedPublicKey,
            curveType: "API_KEY_CURVE_P256",
          },
        ],
        authenticators: [],
        oauthProviders: [],
      },
      {
        userName: "consumer-device",
        apiKeys: [
          {
            apiKeyName: "device-hardware-key",
            publicKey: phoneA.publicKey,
            curveType: "API_KEY_CURVE_P256",
          },
        ],
        authenticators: [],
        oauthProviders: [],
      },
    ],
    wallet: {
      walletName: "approval-signer",
      accounts: [
        {
          curve: "CURVE_ED25519",
          pathFormat: "PATH_FORMAT_BIP32",
          path: "m/44'/501'/0'/0'",
          addressFormat: "ADDRESS_FORMAT_SOLANA",
        },
      ],
    },
    disableEmailAuth: true,
    disableEmailRecovery: true,
    disableOtpEmailAuth: true,
    disableSmsAuth: true,
  });

  const subOrganizationId = created.subOrganizationId;
  const consumerUserId = created.rootUserIds?.[1];
  const address = created.wallet?.addresses?.[0];
  line(`   sub-org ${subOrganizationId}`);
  line(`   S2 address ${address}`);

  const delegated = client(delegatedPublicKey, delegatedPrivateKey, subOrganizationId);
  const asA = client(phoneA.publicKey, phoneA.privateKey, subOrganizationId);
  const asB = client(phoneB.publicKey, phoneB.privateKey, subOrganizationId);
  const sign = (as, options) =>
    as.signTransaction({
      signWith: address,
      unsignedTransaction: unsignedTransaction(address, options),
      type: "TRANSACTION_TYPE_SOLANA",
    });

  let cleanupClient = asA;
  try {
    for (const policy of policies(consumerUserId)) {
      await delegated.createPolicy(policy);
    }
    await delegated.updateRootQuorum({ threshold: 1, userIds: [consumerUserId] });
    const { configs } = await asA.getOrganizationConfigs({ organizationId: subOrganizationId });
    line(`   root quorum now ${JSON.stringify(configs?.quorum?.userIds)} (consumer ${consumerUserId})`);

    line("1. Backend's delegated key adds a key to the Consumer's user (must fail)");
    results.backendCannotEnrol = !(
      await attempt("delegated createApiKeys", () =>
        delegated.createApiKeys({
          userId: consumerUserId,
          apiKeys: [
            {
              apiKeyName: "injected-by-backend",
              publicKey: phoneKey().publicKey,
              curveType: "API_KEY_CURVE_P256",
            },
          ],
        }),
      )
    ).ok;

    line("2. Phone A adds phone B's key to the same user");
    const added = await attempt("A createApiKeys(B)", () =>
      asA.createApiKeys({
        userId: consumerUserId,
        apiKeys: [
          {
            apiKeyName: "device-hardware-key-2",
            publicKey: phoneB.publicKey,
            curveType: "API_KEY_CURVE_P256",
          },
        ],
      }),
    );
    results.aAddsB = added.ok;
    const user = await asA.getUser({ userId: consumerUserId });
    line(`   user now holds ${user.user.apiKeys.length} API keys`);

    line("3. Phone B signs with the same S2 wallet");
    results.bSigns = (await attempt("B SIGN_TRANSACTION_V2 (allowlisted)", () => sign(asB))).ok;
    results.aStillSigns = (await attempt("A SIGN_TRANSACTION_V2 (allowlisted)", () => sign(asA))).ok;

    line("4. A transaction outside the program allowlist (policy check)");
    results.bOutsideRefused = !(
      await attempt("B SIGN_TRANSACTION_V2 (+Memo)", () => sign(asB, { outsideAllowlist: true }))
    ).ok;
    results.aOutsideRefused = !(
      await attempt("A SIGN_TRANSACTION_V2 (+Memo)", () => sign(asA, { outsideAllowlist: true }))
    ).ok;

    line("5. Phone B removes phone A's key");
    const aKeyId = user.user.apiKeys.find((k) => k.apiKeyName === "device-hardware-key")?.apiKeyId;
    results.bRemovesA = (
      await attempt("B deleteApiKeys(A)", () =>
        asB.deleteApiKeys({ userId: consumerUserId, apiKeyIds: [aKeyId] }),
      )
    ).ok;
    if (results.bRemovesA) cleanupClient = asB;
    line(`   removed key id ${aKeyId}`);
    const after = await asB.getUser({ userId: consumerUserId });
    line(`   user now holds ${after.user.apiKeys.map((k) => k.apiKeyName).join(", ")}`);
    results.aRevoked = !(await attempt("A signs right after removal", () => sign(asA))).ok;
    await new Promise((resolve) => setTimeout(resolve, 15_000));
    results.aRevokedAfter15s = !(await attempt("A signs 15s after removal", () => sign(asA))).ok;
  } finally {
    line("6. Deleting the throwaway sub-org with a phone key...");
    const deleted = await attempt("deleteSubOrganization", () =>
      cleanupClient.deleteSubOrganization({ deleteWithoutExport: true }),
    );
    if (!deleted.ok) {
      const fallback = cleanupClient === asA ? asB : asA;
      const retry = await attempt("deleteSubOrganization (other key)", () =>
        fallback.deleteSubOrganization({ deleteWithoutExport: true }),
      );
      if (!retry.ok) line(`   LEFT BEHIND: ${subOrganizationId}`);
    }
  }

  line();
  line("Result");
  line("------");
  for (const [name, value] of Object.entries(results)) {
    line(`   ${value ? "yes" : "NO "}  ${name}`);
  }
  line();
}

main().catch((error) => {
  console.error("\nSmoke test could not run:");
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
