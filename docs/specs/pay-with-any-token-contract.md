# Pay with any token: Checkout contract

A shopper pays a merchant from any asset in their Cash or Investments, signing
only in the Checkout popup. Earn positions are excluded. This spec is the
contract between the Checkout backend and the Checkout popup.

## On-chain shape (built and proven in `packages/smart-account`)

- Policy seed 3 (`CHECKOUT_SWAP_POLICY_SEED`), created at signup when
  `CHECKOUT_SWAP_ENABLED` is on: `checkoutSwapPolicyAction` in
  `src/checkout-swap.ts`. Signers: the Account's primary (passkey) and Prydd's
  guard key, threshold 2.
- A payment is one transaction with one policy call, `buildCheckoutSwap`:
  a Jupiter `shared_accounts_route` into the vault's USDC account, then a USDC
  `TransferChecked` from the vault to Prydd's pooled settlement account,
  `ATA(settlementOwner, USDC)`.
- The popup signs as primary. The backend signs as guard at settle, and only
  for a message it built and pinned. The settlement authority pays fees.
- Proof: `test/checkout-swap.integration.test.ts`, run on both Squads builds.

## Which assets can pay

Use the backend `assessHolding` (`apps/backend/src/coingecko/payable-holding.ts`)
with CoinGecko onchain prices and token info. USDC counts when its balance
covers the order. Any other holding counts when its verdict is `payable`.

- No payable asset: `INSUFFICIENT_BALANCE`, as today.
- Exactly one: pay from it, with no choice shown.
- More than one: return the list and the shopper picks one.

## API

`POST /checkout/authorize` gains an optional `payWith: string` (a mint).

Without `payWith`, when more than one asset can pay, it returns:

```ts
{
  status: 'needs_choice',
  sessionToken: string,      // reused on the follow-up call
  options: PayOption[],      // payable first, then the rest, greyed
}

interface PayOption {
  mint: string;              // USDC's mint for "Dollars"
  label: string;             // "Dollars", "SOL", "Bonk"
  iconUrl: string | null;
  verdict: 'payable' | 'not_enough' | 'thin_market' | 'unsafe' | 'unpriced';
  /** Plain words for a greyed option, e.g. "Not enough trading to cover this". */
  reason: string | null;
  /** What the order takes from this asset, e.g. "1.55M BONK"; null unless payable. */
  amountDisplay: string | null;
  /** What the holding is worth, e.g. "$212.40". */
  holdingDisplay: string | null;
}
```

The follow-up call is `authorize({ reference, payWith })`, authenticated with
the session token the same way a recognised Session is today.

`needs_signature` gains:

```ts
route: 'spending-limit' | 'checkout-swap';
payWith?: { mint: string; label: string; amountRaw: string; decimals: number };
```

`checkout-swap` transactions are built by the backend from a fresh Jupiter
quote. The input is sized so that `minAmountOut >= usdcSettlementRaw`, plus
the price buffer. The message is pinned exactly as for a spend.
`POST /checkout/settle` with a `checkout-swap` attempt:

1. Checks that the signed message equals the pinned one.
2. Adds the guard signature, then the fee payer's.
3. Submits the transaction and awaits confirmation.
4. Forwards `usdcSettlementRaw` from the pool to the merchant's settlement
   endpoint, recorded idempotently against the Payment.
5. Marks the Payment succeeded and fires the usual webhook.

## Attribution

Wherever a CoinGecko-derived amount shows, display "Prices by CoinGecko" with
a link to coingecko.com, close to the data.
