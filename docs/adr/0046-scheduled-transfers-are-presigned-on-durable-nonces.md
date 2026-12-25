# 0046: Scheduled transfers are pre-signed on durable nonces

**Status:** Accepted
**Date:** 2026-12-16
**Deciders:** Product owner and implementation review
**Tags:** payments, solana, keys, backend, mobile

## Context and Problem Statement

A Consumer wants to send money on a later date, once or on repeat: rent every month, an allowance every week. The Account is a Squads smart account, 2 of 3. A Spend above the daily limit needs S1 (the Privy wallet, opened by a passkey) and S2 (the Device Key on the phone, behind Face ID or a fingerprint). Prydd holds only S3, which is for recovery and is never used to move money.

So Prydd cannot send a payment on the Consumer's behalf. Whatever goes out on the date has to have been signed by the Consumer's own keys beforehand, and a normal Solana transaction expires within about two minutes of its blockhash.

## Decision Drivers

- Prydd never gains a key, a delegated signer or a policy that lets it move money the Consumer did not sign for.
- The recipient gets exactly the amount shown. Prydd's fee is on top and on screen.
- As few prompts as possible: one Face ID sets up a whole run.
- The Consumer can cancel alone, at any time, without Prydd's help.
- A short balance on the day fails visibly instead of retrying blindly.

## Considered Options

1. **Pre-signed Spends on durable nonces (Model A).** Each payment is signed at setup with both keys against its own nonce account; Prydd broadcasts it on the date.
2. **A standing per-schedule Squads policy plus a capped Prydd scheduler key (Model B).** One approval, then Prydd's key can pay that recipient up to that amount on that cadence until cancelled. Needs a settings change with the 24 hour time lock.
3. **Privy session signers or a delegated Turnkey key for the Consumer.** Rejected: hands Prydd a signer that can spend.
4. **Token allowance or subscription programs.** Rejected: a new program to trust and audit, and it does not fit a Squads vault.
5. **A Squads SpendingLimit per schedule.** Rejected: one settings change and time lock per schedule, and a limit is not a schedule.

## Decision Outcome

Chosen option: **Model A**, shipped now. Model B is the follow-up for schedules that should run forever without a top-up approval.

### How a wallet schedule works

- **Batch.** One approval signs the next run of payments: daily 30, weekly 12, monthly 12, once 1. When 7, 2 or 1 are left (daily, weekly, monthly) the Consumer gets a push to approve the next batch with one Face ID.
- **Nonce per payment.** Prydd's fee wallet opens one nonce account per payment and pays its rent. Each payment is `[AdvanceNonce, compute price, (open recipient account), Spend with fee, NonceAuthorize to Prydd]`, compiled with the nonce value as its blockhash and Prydd's fee wallet as fee payer.
- **Signing.** The phone reads every payment back before signing (`checkScheduledBatch`): as many payments as the screen said, no two on one nonce, and for each the vault, recipient, token, amount, a fee no higher than the one on screen, and a nonce whose authority is the Consumer's S1. Then S2 signs them all behind one biometric (one `LAContext` on iOS, one prompt on a time-bound Android key; an older per-use Android key prompts once per payment) and S1 signs each silently.
- **Hand-over.** The signed payments are saved first. Then Prydd makes S1 the authority of each nonce, so only the Consumer can void it. A hand-over that stops part-way is finished by the minute job, and a payment is not sent before its own nonce has moved.
- **Sending.** On the date Prydd adds the fee payer signature, saves the signature, simulates, and broadcasts. The payment shows as sending until the chain confirms it, and the same transaction is broadcast again if it was dropped: its nonce lets it land at most once. One that fails on chain has used up its nonce value and needs a new approval. The payment's last instruction gives the nonce back to Prydd, which closes it in a later transaction and recovers the rent.
- **Cancel.** The backend stops the schedule at once, and a cancelled schedule can no longer be approved or retried. For each nonce S1 holds, including those of failed payments and one still on its way, the phone signs a single withdraw of the whole balance to Prydd's fee wallet (silently, through Privy), which makes the payment impossible to send and returns the rent.
- **Failure.** A short balance marks the payment failed and sends a push. Nothing retries on its own; the Consumer can retry from the schedule.
- **Key change.** If the primary or approval signer changes, the signed payments can no longer execute. They are marked as needing approval and the Consumer is asked to approve again.

### Fee

0.5% of each payment, capped at $5, added on top, paid to Prydd in the same token (SOL pays SOL directly to the fee wallet). It covers the nonce rent Prydd fronts and the broadcast fees, with a margin.

A recipient with no account for the token costs $0.10 more, once. The first payment carries it and opens the account in the same transaction, so the rent is never fronted and no payment waits on a daily limit. If the recipient closes that account later, Prydd reopens it within the daily allowance for new recipients; past that, the payment is approved again with the fee in it.

### Naira bank schedules

The naira partner's deposit address lasts minutes, so a bank payment cannot be pre-signed. A bank schedule is a reminder: at 08:00 on the date the Consumer gets a push that opens the prepared bank send, and one tap approves it at that day's rate. If it is not approved that day the payment is marked missed and the next one stays. If the partner ever offers a lasting address per beneficiary, a bank payment becomes a wallet payment to that address.

### Model B, the follow-up

A per-schedule ProgramInteraction policy that only allows a transfer of that token, to that recipient, up to that amount, signed by a dedicated Prydd scheduler key whose own Turnkey policy enforces the cadence. One approval, a 24 hour wait before it starts, cancel or change at any time through a settings change. It removes the top-up prompt but adds an on-chain policy per schedule and a Prydd key that can move money inside those caps, so it needs its own review before it is built.

### Consequences

- Good: Prydd still cannot move money the Consumer did not sign; the worst Prydd can do is not send, or send early (the date is enforced by Prydd, not on chain).
- Good: one Face ID sets up to 30 payments, and cancelling needs no prompt.
- Bad: Prydd fronts about 0.0015 SOL rent per pending payment, up to 30 per schedule, recovered when each is sent or cancelled. A Consumer's own key can close a nonce and keep its rent, so every nonce opened counts toward 60 a day for one Consumer and 600 a day for everyone (about 0.9 SOL).
- Bad: endless schedules ask for a top-up approval; Model B removes that.
- Neutral: a Consumer who cancels from another app, outside Prydd, still voids the payments by closing the nonces with S1.

## More Information

- Proven in LiteSVM against both the mainnet and the devnet Squads program builds (`packages/smart-account/test/nonce.integration.test.ts`): send a month later, replay refused, cancel voids, short balance leaves the nonce untouched, SOL fee leg, rent reclaimed.
- Not yet proven on a real phone: the one-prompt batch signing on iOS and Android, and a live run on mainnet.
