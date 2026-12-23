# 0053: A time lock holds large sends, and Prydd enforces it

**Status:** Accepted
**Date:** 2026-12-22
**Deciders:** Gift Opia
**Tags:** payments, security, backend, mobile

## Context and Problem Statement

A send on Solana cannot be undone. Someone who gets hold of an unlocked phone, or talks a Consumer into a transfer, has the money the moment it is approved. Consumers asked for a time lock: a wait on large payments that gives them time to stop one.

## Decision Drivers

- The wait must not be something a thief can switch off and then send.
- Splitting a payment into small ones must not get around it.
- The Consumer approves once. A wait that needs a second approval later is a reminder, not a payment.
- Prydd must never be able to change a payment the Consumer approved.

## Considered Options

1. **A time lock on the Squads account**: the chain refuses to run any transaction before the wait is over
2. **Hold the request, approve later**: record what the Consumer wants and ask for approval when the wait ends
3. **Approve now, hold the signed payment**: sign on a durable nonce, as a scheduled transfer does, and send it when the wait ends

## Decision Outcome

Chosen option: **"Approve now, hold the signed payment"**, because it reuses the signing, sending and cancelling that scheduled transfers already have (see [0046](./0046-scheduled-transfers-are-presigned-on-durable-nonces.md)) and asks for one approval.

The rules:

- A Consumer picks an amount (every payment, or from $100, $500 or $1,000) and a wait (5, 8, 15 or 30 minutes, or 1 hour). The wait is there to check a payment and stop it, so it is short.
- What was sent in the last 24 hours counts toward the amount. A token with no price always waits.
- A stricter setting applies at once. A weaker one, or turning it off, applies after 24 hours, and the Consumer gets a push when it is requested.
- Bank sends at or above the amount are refused. Their deposit address lasts minutes, so they cannot wait.
- The wait is counted from the approval, so a prompt left open does not use it up.
- A lock needs an Account. Before one is set up, sends leave the login wallet directly and cannot be held.
- A scheduled transfer that would start sooner than the wait is refused. If it was fine when it was set up but is approved so late that a payment is now due sooner than the wait, that payment moves to the end of the wait. Later dates keep their place. A failed payment sent again waits out whatever is left of the wait since it was approved, unless the allowance covers it.
- Waiting is free. A held payment to a new recipient pays what any other send does: nothing for the first three a day, then $0.10 out of the amount, in the token being sent. A token Jupiter has not verified cannot pay it, because its price can be faked, so it waits for the next day instead.
- The amount page says a send will wait, and one approval there is the whole flow. There is no review step.
- A held payment is a send that is waiting, not a scheduled transfer. It counts down on Home and in Activity, where it can be cancelled, and never appears in the Scheduled list.
- A timer sends it the moment the wait ends. The job that sends scheduled transfers every minute picks it up if the server restarted in between.

### Consequences

- ✅ **Good:** One approval, and the Consumer can cancel until the payment goes out.
- ✅ **Good:** Prydd holds a signed payment it cannot alter.
- ⚠️ **Bad:** Prydd enforces the wait, not the chain. Someone holding two of the Account's keys can build and send a transaction without Prydd. The settings page says so.
- ⚠️ **Bad:** Merchant payments, swaps and Earn are not covered.
- ⚠️ **Bad:** The setting is read when a payment is created. A held payment keeps its own wait if the setting changes later.

## Pros and Cons of the Options

### A time lock on the Squads account

- ✅ The chain enforces it.
- ❌ It applies to the whole account, so small sends would wait too.
- ❌ Changing it is an account settings change, which every existing Account would have to approve.

### Hold the request, approve later

- ✅ Nothing signed is stored.
- ❌ The Consumer has to come back at the right time, or the payment never goes.

### Approve now, hold the signed payment

- ✅ One approval, with existing code.
- ❌ Each held payment ties up a nonce account until it goes out or is cancelled.

## More Information

- `apps/backend/src/transfer/time-lock.ts`, `apps/backend/src/transfer/send-limits.ts`
- `apps/backend/src/scheduled/scheduled.service.ts` (`hold`, `held`, `sendWhenHeld`)
- `apps/mobile/utils/heldPayments.ts`
- `apps/mobile/components/held/`
- `apps/mobile/app/time-lock.tsx`, `apps/mobile/hooks/useHeldSend.ts`
