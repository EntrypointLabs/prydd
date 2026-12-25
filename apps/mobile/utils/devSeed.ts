import type { SwapTokenCategory, SwapTokenListing } from "@/utils/swap";
import { SWAP_TOKEN_CATEGORIES, WRAPPED_SOL_MINT } from "@/utils/swap";
import type {
  AccountResponse,
  ProvisioningStep,
  BalancesResponse,
  OtherAssetsStatus,
  StagedChange,
  ListSessionsResponse,
  PrepareTransferResponse,
  RecoveryKey,
  TransferListResponse,
  WalletResponse,
} from "@/utils/apiClient";
import type { PlusStatus } from "@/utils/plus";
import type { WrappedStats } from "@/utils/wrapped";
import {
  PLUS_SWAP_FEE_BPS,
  quoteCovering,
  SWAP_FEE_BPS,
  swapFee,
} from "@prydd/smart-account";
import { PRYDD_FEE_WALLET } from "@/utils/swapTerms";
import { getUsdcMint } from "@/utils/cluster";
import { demoRampActivity } from "@/utils/devSeedFiat";
import type { Jar, JarDetail, JarList } from "@/utils/jars";
import type {
  GroupDetail,
  GroupInput,
  GroupList,
  GroupSummary,
} from "@/utils/groups";

/**
 * Demo seed for screenshots and offline UI work. When enabled, `AuthContext`
 * enters an authenticated state without a Privy/backend round-trip and
 * `apiClient` read methods return the fixtures below, so the money screens
 * render with realistic data on a fresh simulator (where the passkey ceremony
 * can't complete). Strictly dev-gated — `__DEV__` compiles it out of release
 * builds, and it stays inert unless `EXPO_PUBLIC_SEED_DEMO=true`.
 */
export const SEED_DEMO =
  __DEV__ && process.env.EXPO_PUBLIC_SEED_DEMO === "true";

/**
 * Which session tier the seeded session pretends to hold. `entry` renders the
 * looking-not-spending state, which is otherwise unreachable on a simulator
 * because opening a real entry session needs a mailed code.
 */
export const SEED_TIER: "full" | "entry" =
  process.env.EXPO_PUBLIC_SEED_TIER === "entry" ? "entry" : "full";

const WALLET = "GkP9xL7mQwR2sT4vB6nH8jC3dF5aZ1yU2eW4rK6tN9pM";

export const SEED_USER = {
  id: "demo-consumer-0001",
  email: "amara@prydd.co",
  walletAddress: WALLET,
  smart_account_address: WALLET,
};

// The headline total keys off this mint (see utils/balances.ts), so the demo
// balance must use the same mint the app is configured for. Resolved through
// the cluster helper rather than read raw, so the seed cannot disagree with the
// rest of the app about which mint is USDC.
function usdcMint(): string {
  return getUsdcMint();
}

const siteIcon = (domain: string) =>
  `https://www.google.com/s2/favicons?domain=${domain}&sz=128`;

const MISSING_LOGO = "https://prydd.co/__seed__/no-such-logo.png";

const hoursAgo = (h: number) =>
  new Date(Date.now() - h * 3_600_000).toISOString();

export function seedWallet(): WalletResponse {
  return { walletAddress: WALLET, provider: "privy" };
}

/**
 * `EXPO_PUBLIC_SEED_BALANCE=empty` seeds an Account that holds nothing, which
 * is the state every new Consumer starts in and the hardest one to reach with
 * a funded fixture. `usdc` seeds cash and nothing else, the state of a
 * Consumer who has added money but bought no asset.
 */
export function seedBalances(): BalancesResponse {
  if (process.env.EXPO_PUBLIC_SEED_BALANCE === "empty") {
    return { walletAddress: WALLET, tokens: [], fetchedAtSlot: 312_004_918 };
  }
  if (process.env.EXPO_PUBLIC_SEED_BALANCE === "usdc") {
    return {
      walletAddress: WALLET,
      tokens: [
        {
          mint: usdcMint(),
          amountRaw: "2847500000",
          decimals: 6,
          symbol: "USDC",
        },
      ],
      fetchedAtSlot: 312_004_918,
    };
  }
  return {
    walletAddress: WALLET,
    tokens: [
      {
        mint: usdcMint(),
        amountRaw: "2847500000",
        decimals: 6,
        symbol: "USDC",
      },
      {
        mint: "So11111111111111111111111111111111111111112",
        amountRaw: "3250000000",
        decimals: 9,
        symbol: "SOL",
        name: "Solana",
        usdValue: 512.4,
        usdPrice: 157.66,
        priceChange24h: 5.1,
      },
      {
        mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
        amountRaw: "310000000",
        decimals: 6,
        symbol: "JUP",
        name: "Jupiter",
        iconUrl: "https://static.jup.ag/jup/icon.png",
        usdValue: 230.8,
        usdPrice: 0.7445,
        priceChange24h: -0.9,
      },
    ],
    fetchedAtSlot: 312_004_918,
  };
}

/**
 * The backend freezes what each transfer was worth when it indexes it, and the
 * balance chart and the day's change are both drawn from that. Every seeded
 * transfer is USDC, so its value is its face value.
 */
function withFrozenValue<T extends { amountRaw: string }>(row: T) {
  return { ...row, usdValue: (Number(row.amountRaw) / 1e6).toFixed(2) };
}

export function seedTransfers(): TransferListResponse {
  const mint = usdcMint();
  const other = "3nF8kQ2wR5tY7uP1sX4vB6mH9jC0dG2aE5oL8iK3nQ4z";
  const sig = (s: string) =>
    `${s}dEmO5xQ2wR7tY9uP1sX4vB6mH8jC3dF5aZ1yU2eW4rK6tN`;

  return {
    events: [
      {
        id: "evt-1",
        kind: "recovery_key_added",
        subject: "So1111...111112",
        previousSubject: null,
        signature: "3ouU7Kq9vXbN2mRt5wYzA8cD1eF4gH6jK9lM2nP5qR8s",
        occurredAt: hoursAgo(5),
      },
      {
        id: "evt-3",
        kind: "recovery_key_removed",
        subject: "Fq9z...7Kd2",
        previousSubject: null,
        signature: "5pWq2Xr8tYb3nM6kJ9hG4fD1sA7zC2vB5nM8kL3jH6gF",
        occurredAt: hoursAgo(7),
      },
      {
        id: "evt-2",
        kind: "wallet_renamed",
        subject: "Gift",
        previousSubject: "Wallet",
        signature: null,
        occurredAt: hoursAgo(40),
      },
    ],
    nextCursor: null,
    transfers: (
      [
        {
          id: "t-ramp-in",
          direction: "RECEIVE",
          mint,
          amountRaw: "6904024",
          fromAddress: "Pay9rWb2CqKq4xYv8tN3dLmS7eHfUa1o5ZgXjQuAb1",
          toAddress: WALLET,
          status: "CONFIRMED",
          signature: sig("r1"),
          memo: null,
          kind: "transfer",
          merchantName: null,
          ramp: demoRampActivity.deposit,
          createdAt: hoursAgo(0.4),
          confirmedAt: hoursAgo(0.4),
        },
        {
          id: "t-ramp-kuda",
          direction: "SEND",
          mint,
          amountRaw: "3512817",
          fromAddress: WALLET,
          toAddress: "Dep3kQe7VbN2mXc9pLs4dRw6TzYu8oJi1gHa5Kf8Ab2",
          status: "CONFIRMED",
          signature: sig("r2"),
          memo: null,
          kind: "transfer",
          merchantName: null,
          ramp: demoRampActivity.kudaSend,
          createdAt: hoursAgo(0.2),
          confirmedAt: hoursAgo(0.2),
        },
        {
          id: "t-ramp-refund",
          direction: "RECEIVE",
          mint,
          amountRaw: "1187458",
          fromAddress: "Mp6SdLdTHkpomAPp61jCd4NBusdT7XW1Epo2rzGwhK8",
          toAddress: WALLET,
          status: "CONFIRMED",
          signature: sig("r6"),
          memo: null,
          kind: "transfer",
          merchantName: null,
          ramp: { ...demoRampActivity.moniepointSend, refund: true },
          createdAt: hoursAgo(0.1),
          confirmedAt: hoursAgo(0.1),
        },
        {
          id: "t-ramp-legacy",
          direction: "SEND",
          mint,
          amountRaw: "1398601",
          fromAddress: WALLET,
          toAddress: "Leg3kQe7VbN2mXc9pLs4dRw6TzYu8oJi1gHa5Kf8Ab3",
          status: "CONFIRMED",
          signature: sig("r4"),
          memo: null,
          kind: "transfer",
          merchantName: null,
          ramp: demoRampActivity.legacySend,
          createdAt: hoursAgo(1),
          confirmedAt: hoursAgo(1),
        },
        {
          id: "t-ramp-moniepoint",
          direction: "SEND",
          mint,
          amountRaw: "1210226",
          fromAddress: WALLET,
          toAddress: "Mp6SdLdTHkpomAPp61jCd4NBusdT7XW1Epo2rzGwhK8",
          status: "CONFIRMED",
          signature: sig("r7"),
          memo: null,
          kind: "transfer",
          merchantName: null,
          ramp: demoRampActivity.moniepointSend,
          createdAt: hoursAgo(2),
          confirmedAt: hoursAgo(2),
        },
        {
          id: "t-ramp-gtb",
          direction: "SEND",
          mint,
          amountRaw: "30100000",
          fromAddress: WALLET,
          toAddress: "Gt8b2Xr8tYb3nM6kJ9hG4fD1sA7zC2vB5nM8kL3jH6gF",
          status: "CONFIRMED",
          signature: sig("r3"),
          memo: null,
          kind: "transfer",
          merchantName: null,
          ramp: demoRampActivity.gtbSend,
          createdAt: hoursAgo(3),
          confirmedAt: hoursAgo(3),
        },
        {
          id: "t-00",
          direction: "SEND",
          mint,
          amountRaw: "8000000",
          fromAddress: WALLET,
          toAddress: other,
          status: "CONFIRMED",
          signature: sig("p0"),
          memo: null,
          kind: "payment",
          merchantName: "Prydd Shop",
          // Answers 404, the way a Merchant with no logo and no site icon does.
          merchantLogoUrl: MISSING_LOGO,
          merchantCategory: "shopping",
          createdAt: hoursAgo(1),
          confirmedAt: hoursAgo(1),
        },
        {
          id: "t-01",
          direction: "RECEIVE",
          mint,
          amountRaw: "250000000",
          fromAddress: other,
          toAddress: WALLET,
          status: "CONFIRMED",
          signature: sig("a1"),
          memo: "Rent split",
          kind: "transfer",
          merchantName: null,
          createdAt: hoursAgo(2),
          confirmedAt: hoursAgo(2),
        },
        {
          id: "t-02",
          direction: "SEND",
          mint,
          amountRaw: "18750000",
          fromAddress: WALLET,
          toAddress: other,
          status: "CONFIRMED",
          signature: sig("b2"),
          memo: null,
          kind: "payment",
          merchantName: "Blue Bottle Coffee",
          merchantLogoUrl: siteIcon("bluebottlecoffee.com"),
          merchantCategory: "food_drink",
          createdAt: hoursAgo(6),
          confirmedAt: hoursAgo(6),
        },
        {
          id: "t-03",
          direction: "SEND",
          mint,
          amountRaw: "120000000",
          fromAddress: WALLET,
          toAddress: other,
          status: "CONFIRMED",
          signature: sig("c3"),
          memo: "For groceries",
          kind: "transfer",
          merchantName: null,
          createdAt: hoursAgo(26),
          confirmedAt: hoursAgo(26),
        },
        {
          id: "t-04",
          direction: "RECEIVE",
          mint,
          amountRaw: "1500000000",
          fromAddress: other,
          toAddress: WALLET,
          status: "CONFIRMED",
          signature: sig("d4"),
          memo: "Salary",
          kind: "transfer",
          merchantName: null,
          createdAt: hoursAgo(50),
          confirmedAt: hoursAgo(50),
        },
        {
          id: "t-05",
          direction: "SEND",
          mint,
          amountRaw: "64200000",
          fromAddress: WALLET,
          toAddress: other,
          status: "CONFIRMED",
          signature: sig("e5"),
          memo: null,
          kind: "payment",
          merchantName: "Whole Foods Market",
          merchantLogoUrl: null,
          merchantCategory: "groceries",
          createdAt: hoursAgo(74),
          confirmedAt: hoursAgo(74),
        },
        {
          id: "t-06",
          direction: "SEND",
          mint,
          amountRaw: "75000000",
          fromAddress: WALLET,
          toAddress: other,
          status: "CONFIRMED",
          signature: sig("f6"),
          memo: "Split dinner",
          kind: "transfer",
          merchantName: null,
          createdAt: hoursAgo(98),
          confirmedAt: hoursAgo(98),
        },
        {
          id: "t-07",
          direction: "RECEIVE",
          mint,
          amountRaw: "300000000",
          fromAddress: other,
          toAddress: WALLET,
          status: "CONFIRMED",
          signature: sig("g7"),
          memo: "Freelance invoice",
          kind: "transfer",
          merchantName: null,
          createdAt: hoursAgo(122),
          confirmedAt: hoursAgo(122),
        },
        {
          id: "t-08",
          direction: "SEND",
          mint,
          amountRaw: "42000000",
          fromAddress: WALLET,
          toAddress: other,
          status: "CONFIRMED",
          signature: sig("h8"),
          memo: null,
          kind: "payment",
          merchantName: "Uber",
          merchantLogoUrl: siteIcon("uber.com"),
          merchantCategory: "transport",
          createdAt: hoursAgo(146),
          confirmedAt: hoursAgo(146),
        },
      ] satisfies TransferListResponse["transfers"]
    )
      .map((row): TransferListResponse["transfers"][number] =>
        withFrozenValue(row)
      )
      .concat(seedSwaps(mint, sig)),
  };
}

const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

/**
 * Two swaps, shaped as the chain reports them. The first has its paid side
 * twice and its received side missing, as real swaps from an Account have
 * arrived; the second has both sides.
 */
function seedSwaps(
  usdc: string,
  sig: (s: string) => string
): TransferListResponse["transfers"] {
  const venue = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
  const side = (mint: string, amountRaw: string, decimals: number) => ({
    mint,
    amountRaw,
    decimals,
    tokenName: null as string | null,
    tokenSymbol: null as string | null,
    tokenIconUrl: null as string | null,
  });
  const solSwap = {
    pay: side(usdc, "1000000", 6),
    receive: side(WRAPPED_SOL_MINT, "6342817", 9),
    venues: ["AlphaQ", "SolFi V2", "HumidiFi", "AlphaQ"],
  };
  const usdtSwap = {
    pay: {
      ...side(USDT_MINT, "4995400", 6),
      tokenName: "USDT",
      tokenSymbol: "USDT",
    },
    receive: side(usdc, "4989400", 6),
    venues: ["AlphaQ"],
  };
  const leg = (
    id: string,
    signature: string,
    direction: "SEND" | "RECEIVE",
    mint: string,
    amountRaw: string,
    decimals: number,
    swapDetails: typeof solSwap,
    at: number
  ) => ({
    id,
    direction,
    mint,
    amountRaw,
    decimals,
    fromAddress: direction === "SEND" ? WALLET : venue,
    toAddress: direction === "SEND" ? venue : WALLET,
    status: "CONFIRMED" as const,
    signature,
    memo: null,
    kind: "transfer" as const,
    merchantName: null,
    swap: true,
    swapDetails,
    usdValue: null,
    createdAt: hoursAgo(at),
    confirmedAt: hoursAgo(at),
  });
  return [
    leg("t-swap-sol-a", sig("s1"), "SEND", usdc, "1000000", 6, solSwap, 0.1),
    leg("t-swap-sol-b", sig("s1"), "SEND", usdc, "1000000", 6, solSwap, 0.1),
    leg(
      "t-swap-usdt-pay",
      sig("s2"),
      "SEND",
      USDT_MINT,
      "4995400",
      6,
      usdtSwap,
      0.3
    ),
    leg(
      "t-swap-usdt-get",
      sig("s2"),
      "RECEIVE",
      usdc,
      "4989400",
      6,
      usdtSwap,
      0.3
    ),
  ];
}

export function seedSessions(): ListSessionsResponse {
  return {
    sessions: [
      {
        id: "s-00",
        merchantDisplayName: "Prydd Shop",
        merchantLogoUrl: MISSING_LOGO,
        merchantCategory: "shopping",
        createdAt: hoursAgo(48),
        lastUsedAt: hoursAgo(1),
        expiresAt: hoursAgo(-660),
      },
      {
        id: "s-01",
        merchantDisplayName: "Blue Bottle Coffee",
        merchantLogoUrl: siteIcon("bluebottlecoffee.com"),
        merchantCategory: "food_drink",
        createdAt: hoursAgo(240),
        lastUsedAt: hoursAgo(6),
        expiresAt: hoursAgo(-480),
      },
      {
        id: "s-02",
        merchantDisplayName: "Whole Foods Market",
        merchantLogoUrl: null,
        merchantCategory: "groceries",
        createdAt: hoursAgo(400),
        lastUsedAt: hoursAgo(74),
        expiresAt: hoursAgo(-320),
      },
      {
        id: "s-03",
        merchantDisplayName: "Spotify",
        merchantLogoUrl: siteIcon("spotify.com"),
        merchantCategory: "entertainment",
        createdAt: hoursAgo(720),
        lastUsedAt: hoursAgo(30),
        expiresAt: hoursAgo(-600),
      },
    ],
  };
}

export function seedPrepareTransfer(): PrepareTransferResponse {
  return {
    intentId: "demo-intent-0001",
    unsignedTxBase64: "AA==",
    feeLamports: 5000,
    expiresAt: hoursAgo(-1),
  };
}

/**
 * Recovery keys for the demo seed.
 *
 * `EXPO_PUBLIC_SEED_RECOVERY` picks the state, because the interesting ones are
 * the in-flight ones and those cannot be reached on a simulator: staging a key
 * needs two on-device signatures and then a day of waiting.
 *
 * - `one`       a single email key, which is every real Account today
 * - `pending`   a second key staged and still waiting on the chain
 * - `removing`  a key on its way out
 * - `rotating`  the contact address being changed: old key out, new key in
 * - `full`      three keys, so the add button is at capacity
 * - `empty`     no keys, which the backend forbids but the screen must survive
 */
export function seedRecoveryKeys(): RecoveryKey[] {
  const state = process.env.EXPO_PUBLIC_SEED_RECOVERY ?? "one";

  const email: RecoveryKey = {
    id: "rk-01",
    address: WALLET,
    channel: "email",
    channelValue: "amara@prydd.co",
    createdAt: new Date(Date.now() - 86_400_000 * 30).toISOString(),
    status: "active",
    removable: false,
    isContactAddress: true,
  };
  const wallet = (
    id: string,
    status: RecoveryKey["status"],
    removable: boolean
  ): RecoveryKey => ({
    id,
    address: WALLET,
    channel: "external_wallet",
    channelValue: "So11111111111111111111111111111111111111112",
    createdAt: new Date(Date.now() - 86_400_000).toISOString(),
    status,
    removable,
    isContactAddress: false,
  });

  if (state === "empty") return [];
  if (state === "rotating") {
    return [
      { ...email, status: "pending_remove" },
      {
        ...email,
        id: "rk-02",
        channelValue: "amara@proton.me",
        createdAt: new Date().toISOString(),
        status: "pending_add",
        isContactAddress: false,
      },
    ];
  }
  if (state === "pending") {
    return [
      { ...email, removable: false },
      wallet("rk-02", "pending_add", false),
    ];
  }
  if (state === "removing") {
    return [
      { ...email, removable: true },
      wallet("rk-02", "pending_remove", false),
    ];
  }
  if (state === "full") {
    return [
      { ...email, removable: true },
      wallet("rk-02", "active", true),
      wallet("rk-03", "active", true),
    ];
  }
  return [email];
}

/**
 * A staged settings change for the demo seed.
 *
 * `EXPO_PUBLIC_SEED_CHANGE` picks who started it: `self` is the Consumer's own
 * key change, which the home banner carries quietly, and `stranger` is the one
 * that interrupts. Neither is reachable on a simulator otherwise, because
 * staging a change needs two on-device signatures.
 */
export function seedPendingChange(): StagedChange | null {
  const state = process.env.EXPO_PUBLIC_SEED_CHANGE;
  if (state !== "self" && state !== "stranger") return null;

  return {
    transactionIndex: "2",
    status: "Approved",
    approvals: [],
    executableAt: new Date(Date.now() + 23.5 * 3600 * 1000).toISOString(),
    selfInitiated: state === "self",
    kind: state === "self" ? "recovery_key" : null,
  };
}

/**
 * How far the demo Account has got with paying with other assets.
 *
 * `EXPO_PUBLIC_SEED_OTHER_ASSETS` is `off`, `pending` or `ready`. Without it
 * the demo shows the app as it is while the feature is switched off.
 */
/**
 * What `GET /notices` answers in demo mode: nothing, or one notice of the
 * kind `EXPO_PUBLIC_SEED_NOTICE` names (`security` or `info`).
 */
export function seedNotices(): unknown {
  const kind = process.env.EXPO_PUBLIC_SEED_NOTICE;
  if (kind === "security") {
    return [
      {
        id: "demo-security",
        kind,
        title: "Watch out for fake support",
        subtitle: "Prydd never asks for your keys",
        body: [
          "People are posing as Prydd support on Telegram and WhatsApp and asking for recovery keys.",
          "Nobody at Prydd will ever ask for a key, a code or a screen share. Anyone who does is not us.",
          "If you shared anything, move your money to a new Account and tell us from Settings.",
        ],
        link: { label: "Read more", url: "https://prydd.co" },
        until: null,
      },
    ];
  }
  if (kind === "info") {
    return [
      {
        id: "demo-info",
        kind,
        title: "Bank sends pause tonight",
        subtitle: "11pm to 1am, for maintenance",
        body: [
          "Sends to Nigerian banks pause from 11pm to 1am tonight while our partner does maintenance.",
          "Everything else works as usual, and your money stays where it is.",
        ],
        link: null,
        until: null,
      },
    ];
  }
  return [];
}

/**
 * The seeded Consumer's Wrapped. By default it is what a beta user has: a few
 * weeks of December. `EXPO_PUBLIC_SEED_WRAPPED` picks another case: `thin` is
 * someone who has only ever been paid, and `year` is a full twelve months.
 */
export function seedWrapped(year: number): WrappedStats {
  const kuda = { name: "Kuda", logoKey: "kuda" };
  const blueBottle = {
    name: "Blue Bottle Coffee",
    logoUrl: siteIcon("bluebottlecoffee.com"),
  };
  const sol = {
    mint: WRAPPED_SOL_MINT,
    symbol: "SOL",
    name: "Solana",
    iconUrl: null,
  };
  const variant = process.env.EXPO_PUBLIC_SEED_WRAPPED;

  if (variant === "thin") {
    return {
      year,
      transactions: 4,
      activeDays: 3,
      months: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4],
      busiestMonth: 11,
      weekdays: [0, 1, 0, 2, 0, 1, 0],
      night: 0,
      movedUsd: 120,
      sent: { count: 0, usd: 0, people: 0, biggestUsd: 0 },
      received: { count: 4, usd: 120 },
      bank: { count: 0, naira: 0, top: null },
      payments: { count: 0, usd: 0, merchants: 0, top: null },
      swaps: { count: 0, top: null },
      earn: { deposits: 0, depositedUsd: 0 },
      firstAt: new Date(year, 11, 14, 16, 5).toISOString(),
    };
  }

  if (variant === "year") {
    return {
      year,
      transactions: 214,
      activeDays: 96,
      months: [6, 9, 12, 8, 14, 17, 15, 21, 24, 38, 29, 21],
      busiestMonth: 9,
      weekdays: [24, 28, 27, 31, 52, 33, 19],
      night: 22,
      movedUsd: 19_254.9,
      sent: { count: 71, usd: 9_480.2, people: 14, biggestUsd: 1_200 },
      received: { count: 48, usd: 9_162.3 },
      bank: { count: 31, naira: 2_430_000, top: { ...kuda, count: 12 } },
      payments: {
        count: 26,
        usd: 612.4,
        merchants: 7,
        top: { ...blueBottle, count: 9, usd: 58.5 },
      },
      swaps: { count: 19, top: { ...sol, count: 7 } },
      earn: { deposits: 6, depositedUsd: 1_850 },
      firstAt: new Date(year, 0, 4, 9, 30).toISOString(),
    };
  }

  return {
    year,
    transactions: 58,
    activeDays: 17,
    months: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 58],
    busiestMonth: 11,
    weekdays: [6, 8, 7, 9, 15, 8, 5],
    night: 6,
    movedUsd: 4_286.4,
    sent: { count: 22, usd: 1_940.2, people: 9, biggestUsd: 400 },
    received: { count: 14, usd: 2_161.8 },
    bank: { count: 8, naira: 612_000, top: { ...kuda, count: 4 } },
    payments: {
      count: 9,
      usd: 184.4,
      merchants: 4,
      top: { ...blueBottle, count: 4, usd: 26 },
    },
    swaps: { count: 7, top: { ...sol, count: 3 } },
    earn: { deposits: 4, depositedUsd: 650 },
    firstAt: new Date(year, 11, 4, 9, 30).toISOString(),
  };
}

/**
 * Prydd Plus as the seeded Consumer holds it: `member` once they have crossed
 * $100, otherwise part of the way there.
 */
export function seedPlus(): PlusStatus {
  if (process.env.EXPO_PUBLIC_SEED_PLUS === "member") {
    return {
      member: true,
      spentUsd: 412.6,
      thresholdUsd: 100,
      memberSince: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    };
  }
  return {
    member: false,
    spentUsd: 64.2,
    thresholdUsd: 100,
    memberSince: null,
  };
}

export function seedOtherAssets(): OtherAssetsStatus {
  const state = process.env.EXPO_PUBLIC_SEED_OTHER_ASSETS;
  if (state === "pending") {
    return {
      state,
      executableAt: new Date(Date.now() + 23.5 * 3600 * 1000).toISOString(),
    };
  }
  return {
    state: state === "off" || state === "ready" ? state : "unavailable",
  };
}

/**
 * The Account behind the seeded session. Without it `/account/me` is the one
 * read that still leaves the device on a fresh simulator, and a dead backend
 * answers 404, which the error banner shows over every seeded screen.
 */
export function seedAccount(): AccountResponse {
  return {
    address: WALLET,
    signers: {
      primary: "5qT2wR7tY9uP1sX4vB6mH8jC3dF5aZ1yU2eW4rK6tN9p",
      approval: "7uP1sX4vB6mH8jC3dF5aZ1yU2eW4rK6tN9pM5qT2wR7t",
    },
    approvalSubOrgId: "suborg-demo-0001",
    pendingApprovalSigner: null,
    pendingPrimarySigner: null,
    deviceKey: "9jC3dF5aZ1yU2eW4rK6tN9pM5qT2wR7tY9uP1sX4vB6m",
    spendingLimit: {
      mint: usdcMint(),
      maxPerUse: "500000000",
      maxPerPeriod: "1000000000",
      remainingInPeriod: "742500000",
      period: "Daily",
    },
  };
}

/**
 * The seeded Account is already provisioned, so provisioning has nothing left
 * to hand back. Without this the setup poll is the last read that still leaves
 * the device.
 */
export function seedProvisioningStep(): ProvisioningStep {
  return { done: true, needsApprovalSignature: false };
}

const ICONS = "https://static.datapi.jup.ag/token-icons";

/** A few of the assets Swap offers, enough to show every shelf populated. */
export function seedSwapTokens(
  query: string,
  category: SwapTokenCategory | null
): SwapTokenListing[] {
  const wanted = query.trim().toLowerCase();
  const token = (
    mint: string,
    symbol: string,
    name: string,
    decimals: number,
    icon: string,
    shelf: SwapTokenCategory,
    usdPrice: number
  ): SwapTokenListing => ({
    mint,
    symbol,
    name,
    decimals,
    iconUrl: `${ICONS}/${icon}.webp`,
    category: shelf,
    trust: "verified",
    usdPrice,
  });
  const all = [
    token(
      "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
      "USDT",
      "USDT",
      6,
      "36574a5ee2cd469e059d070180985e59fbd57c82a54ea95763fab39973174100",
      "crypto",
      1
    ),
    token(
      "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH",
      "USDG",
      "Global Dollar",
      6,
      "234d4d10c9356ac40b3f8a4dac8cb363beec75ba2f9c8a18157742494193b4d7",
      "crypto",
      0.9997
    ),
    token(
      "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
      "WBTC",
      "Wrapped BTC (Portal)",
      8,
      "010fb6db6c343cd0f90214ab1770278012d0c58a091d1f64715343817dbfb27e",
      "crypto",
      86282.66
    ),
    token(
      "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
      "RAY",
      "Raydium",
      6,
      "e3a3487516776ef5cd3166a0861525d053845b5aa0cf27442a56ca65e673b265",
      "crypto",
      1.84
    ),
    token(
      "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
      "NVDAx",
      "NVIDIA xStock",
      8,
      "5550a81a36c9cce2af5d8b738bcf665c7b4da250a4652dd025107a5d6f0b9458",
      "stocks",
      165
    ),
    token(
      "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W",
      "SPYx",
      "SP500 xStock",
      8,
      "4d04cfdd8396f0c9274d49f135a458b7d4726cc098e3fc69bb3b4124eb24a2f2",
      "stocks",
      719.87
    ),
    token(
      "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
      "Bonk",
      "Bonk",
      5,
      "7461f749f396872bdba0559323970190e22056d87f08792ce597c00f3c23a6d0",
      "meme",
      0.00002134
    ),
    token(
      "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN",
      "TRUMP",
      "OFFICIAL TRUMP",
      6,
      "e142362a7cf11f8765782343c1de0087c7c046c5a0b0a3ad2c301719858ff769",
      "meme",
      0.9213
    ),
  ];
  if (wanted) {
    const copies: SwapTokenListing[] = [
      {
        ...token(
          "Usdt1111111111111111111111111111111111111111",
          "USDT",
          "USDT",
          6,
          "none",
          "crypto",
          0.0004
        ),
        iconUrl: null,
        trust: "caution",
      },
      {
        ...token(
          "Rayd1111111111111111111111111111111111111111",
          "RAYDOG",
          "Raydog",
          6,
          "none",
          "meme",
          0.00012
        ),
        iconUrl: null,
        trust: "unverified",
      },
    ];
    return [...all, ...copies].filter(
      (listed) =>
        listed.name.toLowerCase().includes(wanted) ||
        listed.symbol.toLowerCase().includes(wanted)
    );
  }
  return all.filter((listed) =>
    category ? listed.category === category : listed.category === "crypto"
  );
}

interface SeedToken {
  symbol: string;
  decimals: number;
  usdPrice: number;
}

function seedToken(mint: string): SeedToken | undefined {
  const held: Record<string, SeedToken> = {
    [getUsdcMint()]: { symbol: "USDC", decimals: 6, usdPrice: 1 },
    [WRAPPED_SOL_MINT]: { symbol: "SOL", decimals: 9, usdPrice: 157.66 },
    JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: {
      symbol: "JUP",
      decimals: 6,
      usdPrice: 0.7445,
    },
  };
  if (held[mint]) return held[mint];
  const listed = SWAP_TOKEN_CATEGORIES.flatMap((category) =>
    seedSwapTokens("", category)
  ).find((token) => token.mint === mint);
  return listed?.usdPrice
    ? {
        symbol: listed.symbol,
        decimals: listed.decimals,
        usdPrice: listed.usdPrice,
      }
    : undefined;
}

/**
 * A price for any pair the seed knows, at its listed rates with half a
 * percent of room, so every Swap screen can be shown without a backend.
 */
export function seedSwapQuote(body: {
  inputMint: string;
  outputMint: string;
  amountRaw?: string;
  receiveRaw?: string;
  fee?: boolean;
  plusFee?: boolean;
}) {
  const pay = seedToken(body.inputMint);
  const receive = seedToken(body.outputMint);
  if (!pay || !receive) throw new Error("No seeded price for this pair");
  const slippageBps = 50;
  const charged = body.fee === true && receive.symbol !== "SOL";
  const bps =
    body.plusFee === true && seedPlus().member
      ? PLUS_SWAP_FEE_BPS
      : SWAP_FEE_BPS;
  const wanted =
    body.receiveRaw === undefined
      ? null
      : quoteCovering(BigInt(body.receiveRaw), slippageBps, charged ? bps : 0n);
  const amountInRaw =
    wanted === null
      ? (body.amountRaw ?? "0")
      : String(
          Math.ceil(
            ((Number(wanted) / 10 ** receive.decimals) *
              receive.usdPrice *
              10 ** pay.decimals) /
              pay.usdPrice
          )
        );
  const usd = (Number(amountInRaw) / 10 ** pay.decimals) * pay.usdPrice;
  const out =
    wanted ??
    BigInt(Math.floor((usd / receive.usdPrice) * 10 ** receive.decimals));
  const floor = (out * BigInt(10_000 - slippageBps)) / 10_000n;
  return {
    ...(charged
      ? { feeRaw: swapFee(floor, bps).toString(), feeTo: PRYDD_FEE_WALLET }
      : {}),
    quoteId: `demo-quote-${Date.now()}`,
    inputMint: body.inputMint,
    outputMint: body.outputMint,
    amountInRaw,
    amountOutRaw: out.toString(),
    minAmountOutRaw: (
      (out * BigInt(10_000 - slippageBps)) /
      10_000n
    ).toString(),
    slippageBps,
    venue: "Jupiter",
    venues: ["Jupiter"],
    expiresAt: Math.floor(Date.now() / 1000) + 30,
  };
}

/** What a naira deposit's USDC buys of a Swap token, as the partner would quote it. */
export function seedReceiveCredit(usdcMinor: bigint, mint: string) {
  const token = seedToken(mint);
  if (!token) throw new Error("No seeded price for this token");
  const quoted = seedSwapQuote({
    inputMint: getUsdcMint(),
    outputMint: mint,
    amountRaw: usdcMinor.toString(),
  });
  return {
    currency: token.symbol,
    amountMinor: quoted.amountOutRaw,
    decimals: token.decimals,
    mint,
    estimated: true as const,
  };
}

const DEMO_JARS: Jar[] = [
  {
    id: "00000000-0000-4000-8000-00000000a001",
    name: "December rent",
    art: "rent",
    targetMinor: "1200000000",
    keepUntil: "2027-01-01",
    kept: true,
    valueMinor: "842180000",
    availableMinor: "842180000",
    earnedMinor: "12180000",
    pending: false,
    createdAt: "2026-09-02T10:00:00.000Z",
  },
  {
    id: "00000000-0000-4000-8000-00000000a002",
    name: "Lisbon trip",
    art: "travel",
    targetMinor: "2500000000",
    keepUntil: null,
    kept: false,
    valueMinor: "615400000",
    availableMinor: "615400000",
    earnedMinor: "5400000",
    pending: false,
    createdAt: "2026-10-14T10:00:00.000Z",
  },
  {
    id: "00000000-0000-4000-8000-00000000a003",
    name: "Rainy day",
    art: "rainy-day",
    targetMinor: null,
    keepUntil: null,
    kept: false,
    valueMinor: "200310000",
    availableMinor: "200310000",
    earnedMinor: "310000",
    pending: false,
    createdAt: "2026-12-01T10:00:00.000Z",
  },
];
const DEMO_JAR_MARKET = {
  apy: 0.0612,
  depositableMinor: "1840250000",
  depositsOpen: true,
  withdrawalsOpen: true,
};

export function seedJars(): JarList {
  return {
    jars: DEMO_JARS,
    totalMinor: DEMO_JARS.reduce(
      (n, j) => n + BigInt(j.valueMinor ?? "0"),
      0n
    ).toString(),
    ...DEMO_JAR_MARKET,
  };
}

export function seedJar(id: string): JarDetail {
  const jar = DEMO_JARS.find((j) => j.id === id) ?? DEMO_JARS[0];
  return {
    ...jar,
    ...DEMO_JAR_MARKET,
    activity: [
      {
        signature: "demo-jar-3",
        direction: "in",
        status: "confirmed",
        amountMinor: "300000000",
        penaltyMinor: null,
        at: "2026-12-01T09:12:00.000Z",
      },
      {
        signature: "demo-jar-2",
        direction: "in",
        status: "confirmed",
        amountMinor: "250000000",
        penaltyMinor: null,
        at: "2026-11-01T09:12:00.000Z",
      },
      {
        signature: "demo-jar-1",
        direction: "in",
        status: "confirmed",
        amountMinor: "280000000",
        penaltyMinor: null,
        at: jar.createdAt,
      },
    ],
  };
}

const DEMO_GROUP_HOME = "00000000-0000-4000-8000-00000000b001";
const DEMO_GROUP_TRIP = "00000000-0000-4000-8000-00000000b002";
const DEMO_GROUP_FLAT = "00000000-0000-4000-8000-00000000b003";
const DEMO_GROUP_GIFT = "00000000-0000-4000-8000-00000000b004";
const DEMO_GROUP_CLUB = "00000000-0000-4000-8000-00000000b005";
const demoTomorrowAt = (hours: number, minutes: number) => {
  const at = new Date();
  at.setDate(at.getDate() + 1);
  at.setHours(hours, minutes, 0, 0);
  return at.toISOString();
};
const demoMe = { userId: "demo-me", name: null, isMe: true };
const demoPerson = (name: string) => ({
  userId: `demo-${name}`,
  name,
  isMe: false,
});
const demoMember = (
  p: { userId: string; name: string | null; isMe: boolean },
  position: number
) => ({
  ...p,
  isCreator: position === 0,
  position,
  signer: `Demo${position}Signer1111111111111111111111111111`,
});

const DEMO_GROUPS: GroupDetail[] = [
  {
    id: DEMO_GROUP_HOME,
    name: "Our home",
    kind: "joint",
    art: "home",
    status: "active",
    memberCount: 2,
    seats: 2,
    balanceRaw: "1240500000",
    waitingCount: 1,
    leavingReadyAt: null,
    leaving: null,
    settingsAddress: "DemoHomeSettings111111111111111111111111111",
    vaultAddress: "DemoHomeVau1t1111111111111111111111111111111",
    dailyLimitRaw: "200000000",
    myRemainingTodayRaw: "145000000",
    members: [demoMember(demoMe, 0), demoMember(demoPerson("tolu"), 1)],
    waiting: [
      {
        id: "demo-pay-1",
        amountRaw: "450000000",
        recipientLabel: "@ade",
        destination: "DemoAde111111111111111111111111111111111111",
        note: "December service charge",
        proposedBy: demoPerson("tolu"),
        createdAt: "2026-12-16T08:40:00.000Z",
        transactionIndex: "3",
        myVote: null,
      },
    ],
    activity: [
      {
        id: "demo-act-1",
        amountRaw: "55000000",
        recipientLabel: "@mamaput",
        by: demoMe,
        status: "sent",
        route: "alone",
        createdAt: "2026-12-16T07:10:00.000Z",
      },
      {
        id: "demo-act-2",
        amountRaw: "820000000",
        recipientLabel: "@ade",
        by: demoPerson("tolu"),
        status: "sent",
        route: "shared",
        createdAt: "2026-11-30T12:00:00.000Z",
      },
    ],
  },
  {
    id: DEMO_GROUP_TRIP,
    name: "Lisbon trip",
    kind: "trip",
    art: "travel",
    status: "active",
    memberCount: 4,
    seats: 4,
    balanceRaw: "2880000000",
    waitingCount: 0,
    leavingReadyAt: null,
    leaving: {
      member: demoPerson("kemi"),
      transactionIndex: "4",
      requestedAt: "2026-12-16T18:20:00.000Z",
      readyAt: null,
    },
    settingsAddress: "DemoTripSettings111111111111111111111111111",
    vaultAddress: "DemoTripVau1t1111111111111111111111111111111",
    dailyLimitRaw: "100000000",
    myRemainingTodayRaw: "100000000",
    members: [
      demoMember(demoMe, 0),
      demoMember(demoPerson("tolu"), 1),
      demoMember(demoPerson("kemi"), 2),
      demoMember(demoPerson("dayo"), 3),
    ],
    waiting: [
      {
        id: "demo-pay-2",
        amountRaw: "600000000",
        recipientLabel: "@casa.alfama",
        destination: "DemoCasa11111111111111111111111111111111111",
        note: "Apartment, 5 nights",
        proposedBy: demoMe,
        createdAt: "2026-12-15T19:02:00.000Z",
        transactionIndex: "1",
        myVote: null,
      },
      {
        id: "demo-pay-3",
        amountRaw: "240000000",
        recipientLabel: "@tram28",
        destination: "DemoTram1111111111111111111111111111111111",
        note: "Day passes for everyone",
        proposedBy: demoPerson("kemi"),
        createdAt: "2026-12-16T09:15:00.000Z",
        transactionIndex: "2",
        myVote: "declined",
      },
    ],
    activity: [
      {
        id: "demo-act-3",
        amountRaw: "84000000",
        recipientLabel: "@kemi",
        by: demoPerson("dayo"),
        status: "sent",
        route: "alone",
        createdAt: "2026-12-14T16:30:00.000Z",
      },
    ],
  },
  {
    id: DEMO_GROUP_FLAT,
    name: "Flat 4B",
    kind: "joint",
    art: "home",
    status: "active",
    memberCount: 3,
    seats: 3,
    balanceRaw: "615000000",
    waitingCount: 0,
    leavingReadyAt: demoTomorrowAt(14, 5),
    leaving: {
      member: demoMe,
      transactionIndex: "6",
      requestedAt: "2026-12-16T10:00:00.000Z",
      readyAt: demoTomorrowAt(14, 5),
    },
    settingsAddress: "DemoFlatSettings111111111111111111111111111",
    vaultAddress: "DemoFlatVau1t1111111111111111111111111111111",
    dailyLimitRaw: "200000000",
    myRemainingTodayRaw: "200000000",
    members: [
      demoMember(demoPerson("ade"), 0),
      demoMember(demoMe, 1),
      demoMember(demoPerson("tolu"), 2),
    ],
    waiting: [],
    activity: [
      {
        id: "demo-act-4",
        amountRaw: "300000000",
        recipientLabel: "@landlord.bode",
        by: demoPerson("ade"),
        status: "cancelled",
        route: "shared",
        createdAt: "2026-12-15T09:00:00.000Z",
      },
      {
        id: "demo-act-5",
        amountRaw: "42000000",
        recipientLabel: "@ikeja.electric",
        by: demoMe,
        status: "sent",
        route: "alone",
        createdAt: "2026-12-12T17:45:00.000Z",
      },
    ],
  },
  {
    id: DEMO_GROUP_GIFT,
    name: "Gift for mum",
    kind: "trip",
    art: "gift",
    status: "active",
    memberCount: 2,
    seats: 2,
    balanceRaw: "0",
    waitingCount: 0,
    leavingReadyAt: null,
    leaving: null,
    settingsAddress: "DemoGiftSettings111111111111111111111111111",
    vaultAddress: "DemoGiftVau1t1111111111111111111111111111111",
    dailyLimitRaw: "100000000",
    myRemainingTodayRaw: "100000000",
    members: [demoMember(demoMe, 0), demoMember(demoPerson("dayo"), 1)],
    waiting: [],
    activity: [
      {
        id: "demo-act-6",
        amountRaw: "150000000",
        recipientLabel: "@florist.lekki",
        by: demoPerson("dayo"),
        status: "sent",
        route: "alone",
        createdAt: "2026-12-08T11:20:00.000Z",
      },
    ],
  },
  {
    id: DEMO_GROUP_CLUB,
    name: "Book club",
    kind: "trip",
    art: "education",
    status: "active",
    memberCount: 3,
    seats: 3,
    balanceRaw: "96000000",
    waitingCount: 0,
    leavingReadyAt: null,
    leaving: null,
    settingsAddress: "DemoClubSettings111111111111111111111111111",
    vaultAddress: "DemoClubVau1t1111111111111111111111111111111",
    dailyLimitRaw: "50000000",
    myRemainingTodayRaw: "50000000",
    members: [
      demoMember(demoMe, 0),
      demoMember(demoPerson("kemi"), 1),
      demoMember(demoPerson("dayo"), 2),
    ],
    waiting: [],
    activity: [],
  },
];

const summaryOf = (g: GroupDetail): GroupSummary => ({
  id: g.id,
  name: g.name,
  kind: g.kind,
  art: g.art,
  status: g.status,
  memberCount: g.memberCount,
  vaultAddress: g.vaultAddress,
  balanceRaw: g.balanceRaw,
  waitingCount:
    g.waiting.filter((p) => !p.proposedBy.isMe && !p.myVote).length +
    (g.leaving && !g.leaving.member.isMe && !g.leaving.readyAt ? 1 : 0),
  leavingReadyAt: g.leaving?.readyAt ?? null,
});

export async function seedGroups(): Promise<GroupList> {
  return {
    groups: DEMO_GROUPS.map((g) => ({ ...summaryOf(g), mustEmpty: true })),
    movements: [],
    movementsCompleteAfter: null,
    canCreate: true,
  };
}

export async function seedGroup(id: string): Promise<GroupDetail> {
  const group = DEMO_GROUPS.find((g) => g.id === id) ?? DEMO_GROUPS[0];
  return { ...group, waitingCount: summaryOf(group).waitingCount };
}

export async function seedCreateGroup(input: GroupInput) {
  const id = `00000000-0000-4000-8000-${String(DEMO_GROUPS.length + 1).padStart(12, "0")}`;
  DEMO_GROUPS.push({
    id,
    name: input.name,
    kind: input.kind,
    art: input.art,
    status: "active",
    memberCount: input.memberNames.length + 1,
    seats: input.memberNames.length + 1,
    balanceRaw: "0",
    waitingCount: 0,
    leavingReadyAt: null,
    leaving: null,
    settingsAddress: "DemoNewSettings1111111111111111111111111111",
    vaultAddress: "DemoNewVau1t11111111111111111111111111111111",
    dailyLimitRaw: input.dailyLimitRaw,
    myRemainingTodayRaw: input.dailyLimitRaw,
    members: [
      demoMember(demoMe, 0),
      ...input.memberNames.map((n, i) => demoMember(demoPerson(n), i + 1)),
    ],
    waiting: [],
    activity: [],
  });
  return { id };
}

export async function seedGroupPayment(group: GroupDetail, amountRaw: string) {
  const live = DEMO_GROUPS.find((g) => g.id === group.id);
  if (!live) return { status: "sent" as const };
  const amount = BigInt(amountRaw);
  const alone = amount <= BigInt(live.myRemainingTodayRaw);
  if (alone) {
    live.balanceRaw = String(BigInt(live.balanceRaw) - amount);
    live.myRemainingTodayRaw = String(
      BigInt(live.myRemainingTodayRaw) - amount
    );
    live.activity.unshift({
      id: `demo-act-${Date.now()}`,
      amountRaw,
      recipientLabel: "@tolu",
      by: demoMe,
      status: "sent",
      route: "alone",
      createdAt: new Date().toISOString(),
    });
  } else {
    live.waiting.unshift({
      id: `demo-pay-${Date.now()}`,
      amountRaw,
      recipientLabel: "@tolu",
      destination: "DemoTo1u1111111111111111111111111111111111",
      note: null,
      proposedBy: demoMe,
      createdAt: new Date().toISOString(),
      transactionIndex: String(live.waiting.length + 5),
      myVote: null,
    });
  }
  return {
    status: "sent" as const,
    route: alone ? ("alone" as const) : ("shared" as const),
  };
}

export async function seedGroupDecision(
  group: GroupDetail,
  paymentId: string,
  decision: "approve" | "decline"
) {
  const live = DEMO_GROUPS.find((g) => g.id === group.id);
  const payment = live?.waiting.find((p) => p.id === paymentId);
  if (!live || !payment) return { status: "sent" as const };
  live.waiting = live.waiting.filter((p) => p.id !== paymentId);
  if (decision === "approve")
    live.balanceRaw = String(
      BigInt(live.balanceRaw) - BigInt(payment.amountRaw)
    );
  live.activity.unshift({
    id: `demo-act-${Date.now()}`,
    amountRaw: payment.amountRaw,
    recipientLabel: payment.recipientLabel,
    by: payment.proposedBy,
    status: decision === "approve" ? "sent" : "declined",
    route: "shared",
    createdAt: new Date().toISOString(),
  });
  return { status: "sent" as const };
}

export async function seedGroupLeave(group: GroupDetail) {
  const index = DEMO_GROUPS.findIndex((g) => g.id === group.id);
  const live = DEMO_GROUPS[index];
  if (!live) return { status: "sent" as const };
  if (live.memberCount <= 2) {
    DEMO_GROUPS.splice(index, 1);
    return { status: "closed" as const };
  }
  live.leaving = {
    member: demoMe,
    transactionIndex: String(live.waiting.length + 7),
    requestedAt: new Date().toISOString(),
    readyAt: null,
  };
  return { status: "sent" as const };
}

export async function seedGroupLeaveConfirm(group: GroupDetail) {
  const live = DEMO_GROUPS.find((g) => g.id === group.id);
  if (live?.leaving)
    live.leaving = {
      ...live.leaving,
      readyAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
    };
  return { status: "sent" as const };
}
