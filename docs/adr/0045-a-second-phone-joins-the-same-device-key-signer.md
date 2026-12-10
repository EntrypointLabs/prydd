# 0045: A second phone joins the same Device Key signer

**Status:** Accepted
**Date:** 2026-12-09
**Deciders:** Product owner and implementation review
**Tags:** security, keys, turnkey, backend, mobile

## Context and Problem Statement

A Consumer who made their Account on one phone wants to use it on another, for example an iPhone and a Solana Seeker. The Account is a Squads smart account, 2 of 3, with a 24 hour time lock on settings changes. Its signers are S1 (the Privy wallet opened by a passkey), S2 (a Turnkey key opened by the phone's hardware key, the Device Key) and S3 (Prydd's, released after an email code, for recovery only).

Today a second phone can sign in with the passkey but cannot approve anything: the only way to give it a Device Key is the lost-phone rotation, which replaces the first phone's key after a day and leaves the first phone unable to approve. That is the wrong tool for someone who still holds both phones.

Real-device tests on 2026-12-09 proved the parts: the new phone signs in with the old phone's passkey across devices (QR on the new phone, Face ID on the old), saves its own passkey to the same Privy user, and the old phone's hardware key can add the new phone's hardware key as a second API key on the same Turnkey user, after which both sign as S2.

## Decision Drivers

- Nothing on-chain changes: same S1, same S2 address, same Account settings, no time lock.
- An email code alone never adds a passkey or a Device Key, and the backend never adds one.
- The old phone must be physically involved, with Face ID, and must see which phone it is approving.
- Both phones keep working; either can remove the other.
- The 24 hour rotations for a lost phone stay as they are.

## Considered Options

1. **Second API key on the same Turnkey user, added by the old phone.** No Squads transaction.
2. **A fourth and fifth signer on the Squads account** for the second phone's keys. Rejected on 2026-12-09: a settings change, a time lock, and a larger signer set to reason about.
3. **Reuse the lost-phone rotation.** Replaces the first phone; wrong for someone who still has it.

## Decision Outcome

Chosen option: **"Second API key on the same Turnkey user"**.

- **Request.** The new phone, signed in with a passkey, makes a hardware key, attests it (App Attest on iOS, Key Attestation on Android) and files a link request with its name. The backend verifies the attestation and records the request. It writes nothing to Turnkey.
- **Notice.** Every other phone on the Account gets a push and a card on Home: "<phone> wants to use your Account".
- **Approve.** The old phone shows the request, the Consumer approves with Face ID or fingerprint, and the old phone stamps `CREATE_API_KEYS_V2` on the sub-organization's consumer user, adding exactly the attested key. The backend then reads the user's API keys back from Turnkey and marks the request approved only if the key is there.
- **Decline.** "This isn't my phone" closes the request; the new phone is told.
- **Remove.** Either phone can remove the other: it stamps `DELETE_API_KEYS`, and the backend reads back that the key is gone before marking it removed. The last key can't be removed.
- **Where keys live.** `device_keys` holds one row per hardware key on an Account's current sub-organization, and `device_link_requests` holds requests. Presence proofs accept any active key. A rotation moves the Account to a new sub-organization, so keys on the old one stop counting without any change here.
- **Expiry.** A request lasts 10 minutes.

### Consequences

- Good: a planned second phone is a one-tap event with nothing on-chain, as D10c intended.
- Good: the backend still holds no authority over S2; it only reads Turnkey.
- Bad: a phone that is lost while still linked must be removed from the other phone, or by recovery, before its key stops working.
- Neutral: CBN's rule on devices per Consumer is not decided here and is flagged for counsel.

## More Information

- Spec D10c, `docs/specs/account-security-model-decisions.md`.
- `apps/backend/scripts/smoke-test-second-device-key.mjs` proves the Turnkey part.
