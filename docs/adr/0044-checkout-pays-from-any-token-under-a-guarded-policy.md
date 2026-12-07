# 0044: Checkout pays from any held token under a guarded policy

**Status:** Proposed
**Date:** 2026-12-07
**Deciders:** Founder, engineering
**Tags:** checkout, solana, backend, mobile, security

## Context and Problem Statement

Shoppers want to pay a merchant from whatever they hold in Cash or Investments, not only from Dollars. The payment has to feel like Apple Pay or Stripe Link: one confirmation in the Checkout popup, with no approval on the phone. It also has to work for any token, including one launched tomorrow, so a curated token list is ruled out.

The Account's existing policies cannot do this. The spending-limit policy only moves USDC. The above-limit policy can swap, but it needs the phone's approval key. A swap signed by the passkey alone, with caller-chosen route terms, would let anyone holding a stolen passkey sell the Account's holdings into a pool they control.

## Decision Drivers

- Popup-only signing: the shopper's passkey is the only key they use.
- No token list: any token with a real market must be payable.
- Money may leave the Account only to Prydd, and only as USDC worth the order.
- Pre-launch: no upgrade path for existing Accounts.

## Considered Options

1. **A third Squads policy, passkey plus a Prydd guard key** — one transaction swaps through Jupiter into the vault's USDC account, then pays Prydd's pooled settlement account.
2. **Passkey-only policy with pinned destinations** — the same pins, without the guard.
3. **Route the swap through the above-limit policy** — reuse the phone approval.

## Decision Outcome

Chosen option: **"A third Squads policy, passkey plus a Prydd guard key"**, because the pins stop money leaving to anyone but Prydd, and the guard stops a stolen passkey from choosing a bad route.

The policy (seed 3, threshold 2, signers primary and guard, no spending limits, no hooks) allows exactly two inner instructions:

- a Jupiter `shared_accounts_route` (discriminator pinned) whose output is the vault's USDC account and which takes no platform fee;
- a USDC `TransferChecked` to `ATA(settlementOwner, USDC)`.

The backend builds every payment from a fresh Jupiter quote, sized from CoinGecko prices, and the guard signs only a message the backend built and pinned. After the payment confirms, the backend forwards the order's USDC from the pool to the merchant, once per Payment.

New Accounts get the policy at signup when `CHECKOUT_SWAP_ENABLED` is on. The phone checks the policy exactly, against the public guard and settlement-owner keys in its own config, before signing.

### Consequences

- ✅ **Good:** one confirmation in the popup pays from any liquid token.
- ✅ **Good:** a stolen passkey alone cannot move anything under this policy.
- ⚠️ **Bad:** Prydd's guard key and settlement pool become critical infrastructure; a leaked guard key plus a stolen passkey could route a swap badly, though money still lands only at Prydd.
- ⚠️ **Bad:** merchants are paid in a second transaction from a pooled account, not directly.
- ⚠️ **Bad:** native SOL cannot pay yet (it needs a wrap the policy does not allow).
- ⚠️ **Bad:** signup is now two transactions; the policy creates exceed the heap, so tx B requests a 256 KiB heap frame.

## Pros and Cons of the Options

### Passkey-only policy with pinned destinations

- ✅ no server key on the payment path
- ❌ the route's pool and price are caller-chosen, so a stolen passkey can sell holdings into an attacker's pool

### Route the swap through the above-limit policy

- ✅ no new policy
- ❌ needs the phone approval on every payment, which breaks the popup-only flow

## More Information

- Contract: `docs/specs/pay-with-any-token-contract.md`
- Policy and builders: `packages/smart-account/src/checkout-swap.ts`
- Proofs: `packages/smart-account/test/checkout-swap.integration.test.ts`, `checkout-swap.mainnet-dryrun.test.ts`
