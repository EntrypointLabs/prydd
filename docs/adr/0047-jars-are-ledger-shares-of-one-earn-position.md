# 0047: Jars are ledger shares of one Earn position, with the early charge in the redemption

**Status:** Proposed
**Date:** 2026-12-16
**Deciders:** Founder, engineering
**Tags:** earn, solana, backend, mobile

## Context and Problem Statement

A Jar is money set aside for a goal. The founder wants Jar money to keep earning like Earn, to be kept until a date the Consumer picks, and to cost something when it is taken out early: the interest that money earned plus 1%. Jar money counts in the total balance but shows as its own row in the balance breakdown, not under Earn.

The Account is one Squads vault. Earn already lends USDC to Jupiter from it through the earn forwarder, under the two-key above-limit policy. The question is where Jar money lives on chain, and how the early charge is collected so it cannot be skipped.

## Decision Drivers

- No new keys, policies or settings changes for existing Accounts (about 50 Consumers already hold money).
- The early charge has to be enforced, not trusted: no single key, Prydd's included, can move money.
- Every Earn move must still fit in one 1232-byte transaction.
- The phone checks the exact message it signs, as it does for Earn.

## Considered Options

1. **Ledger shares of the existing Earn position**: one Jupiter USDC position; the backend records which receipt shares each Jar bought.
2. **A separate on-chain account per Jar**: a second vault index or PDA per Jar holding its own receipts.
3. **A locking program**: a new program that holds Jar receipts until a date.

## Decision Outcome

Chosen option: **"Ledger shares of the existing Earn position"**, because it reuses the proven Earn path and policy with no change to any Account, and the early charge can ride inside the same redemption.

- Every Earn move carries an optional Jar id. A Jar owns the receipt shares its own deposits bought. Its principal leaves at average cost, so what it earned is its value less its remaining principal.
- Plain Earn leaves Jar shares out of its balance, its withdrawals and its earnings. A withdrawal from plain Earn or from a Jar reserves the other side's shares, and the phone checks that the shares left behind match what the server says it reserved.
- Breaking a kept Jar early adds one USDC TransferChecked from the vault to the fee payer's USDC account, inside the redemption's revoke policy call. It is part of the two-key approval and the transaction fails as a whole if the transfer cannot land, so the redemption cannot happen without the charge. The phone agrees only to a charge at or under the estimate it showed.

- Every withdrawal is checked again when it is submitted, one at a time per Consumer, against the shares the vault holds less what Jars own and what unconfirmed moves have spoken for. Two approved together can never both take the same shares. An unconfirmed move lets go of its shares only once its transaction can no longer land.
- While a Jar owns any of the receipt, Prydd will not send, swap or schedule that token. It leaves only through its Jar, where the charge is taken.

### Consequences

- ✅ **Good:** Existing Accounts get Jars with no settings change and no new signer.
- ✅ **Good:** The charge is enforced by the same two signatures that release the money.
- ✅ **Good:** A redemption with the charge is 916 bytes, well under 1232.
- ⚠️ **Bad:** The lock is a rule the backend and phone keep, not a chain rule. Both keys together can still redeem a kept Jar's shares through plain Earn: the backend refuses to build it, and on a full withdrawal the phone checks that the reserved shares stay.
- ⚠️ **Bad:** A Jar's balance is only as right as the ledger. Moves are reconciled from chain before every Jar read.

## Pros and Cons of the Options

### Ledger shares of the existing Earn position

- ✅ Reuses the Earn forwarder, policy and lookup table as they are.
- ✅ One position earns one rate; no dust across many accounts.
- ❌ Separation between Jars and plain Earn lives in the backend ledger.

### A separate on-chain account per Jar

- ✅ Each Jar's money is visible on chain on its own.
- ❌ Needs new accounts and policy entries for every existing Account, so settings changes behind the 24-hour time lock.
- ❌ Rent and transaction size grow with each Jar.

### A locking program

- ✅ The date would be a chain rule.
- ❌ A new program to write, audit and add to the allowlist.
- ❌ Jupiter receipts would leave the vault, outside the Account's own policy.

## More Information

- `packages/smart-account/src/earn.ts`: `penaltyRaw` on `buildEarnInstructions`.
- `packages/smart-account/test/integration.test.ts`: the charge proven in LiteSVM against the devnet and mainnet Squads builds, and the redemption failing whole when the fee payer has no USDC account.
- `apps/backend/src/earn/jars.ts`: holdings, earned and charge maths.
