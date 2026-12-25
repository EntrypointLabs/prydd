# 0048: Groups are shared Accounts signed by their members, with no Prydd key

**Status:** Proposed
**Date:** 2026-12-16
**Deciders:** Founder, engineering
**Tags:** groups, solana, backend, mobile

## Context and Problem Statement

The founder wants two kinds of shared money: a joint account, where partners both fund and spend and anything above a threshold needs the other's approval, and a trip pot, where nobody can become a bottleneck. In the founder's words, a group chat that is a multisig. The personal Account's promise ("only you can send or withdraw") cannot hold for money that belongs to several people, so the group needs its own rules on chain.

The question is where group money lives, who signs for it, and how a payment above the limit waits for a second person without Prydd being able to move it.

## Decision Drivers

- No single key, Prydd's included, can move group money above a member's own limit.
- Small payments go through with one person, so a trip pot never waits on someone asleep.
- Nothing changes on any existing personal Account (about 50 Consumers already hold money).
- The phone checks the exact message it signs, as it does for Send and Earn.

## Considered Options

1. **One Squads Account per group, signed by each member's primary key**, with a daily Spending Limit per member and a two-person policy for anything bigger.
2. **Group money held inside each member's personal Account**, tracked as ledger shares like Jars.
3. **A group Account that also carries a Prydd key**, so Prydd can recover a member who loses their key.

## Decision Outcome

Chosen option: **"One Squads Account per group, signed by each member's primary key"**, because it is the only option where the chain itself enforces both the per-person limit and the second approval.

- The fee payer creates the group with only the creator as signer, then the creator signs the setup steps: a daily Spending Limit for each member, one shared policy that lets any two members transfer the group's USDC and nothing else, and a closing step that adds the other members, sets the threshold to two and sets the 24-hour time lock on settings changes.
- A group starts with two to five members. A member can leave it, and the money stays (ADR 0049). Each member signs with the primary key of their personal Account, which signs from their session, so every payment also needs the device presence proof that a Send needs.
- Before a group opens, Prydd reads every account it holds, its USDC account included, and refuses one with a rule, a delegate or an owner that setup did not put there. Until then the creator is its only signer and could have left themselves a way in.
- A person can have 10 groups they started and be in 30 that others started. The two are counted apart, so being added to groups never stops someone starting their own.
- Anyone can add anyone to a group, so one that someone else started counts as yours only once you have sent it money from Prydd, asked for a payment or approved one. Until then it does not use up your 30, and its money does not stop you deleting your account. Your list shows every group you use and the newest 30 you have not used yet. The cost: money left in a group by a member who never used it can go out only within the others' daily limits.
- A payment within the member's own daily limit goes alone. Anything bigger becomes a proposal under the shared policy; the first other member to approve also executes it and closes the proposal, with the rent going back to the fee payer.
- A decline is a vote. In a group of two it settles the proposal and closes it in the same transaction. In a bigger group the others can still approve, so the payment keeps waiting until enough members decline that two approvals are out of reach.
- Changing who is in a group goes through the group's own settings: two members and the 24-hour lock, the same as a personal Account.
- Group money counts in the Consumer's total balance and shows as its own row in the balance breakdown, beside Jars.
- Presets: a joint account starts at $200 a day each, a trip pot at $100.

### Consequences

- ✅ **Good:** Both rules are on chain. Prydd cannot pay from a group, and no member can pay above their own limit alone.
- ✅ **Good:** Personal Accounts are untouched; a group is a new Account beside them.
- ⚠️ **Bad:** There is no Prydd key, so Prydd cannot help a group recover a member's key. A Squads settings-change policy reports success without ever writing the new signer, on both the devnet and mainnet builds, so a Prydd-held recovery path could not be relied on.
- ⚠️ **Bad:** If a member's primary key is replaced (a recovery on their personal Account), the group still names the old key. Two other members can swap it after the lock. In a group of two that is not possible: the remaining member can still spend alone up to their daily limit, which is how the money comes out.
- ⚠️ **Bad:** Group vaults are not yet watched by the deposit webhook, so money added to a group does not show as activity until that is added.

## Pros and Cons of the Options

### One Squads Account per group, signed by each member's primary key

- ✅ Spending Limits and the two-person policy are chain rules.
- ✅ Reuses the Spending Limit route the personal Account already uses for Send.
- ❌ Setup takes a few signatures from the creator, one per batch of policies.

### Group money inside each member's personal Account

- ✅ No new Accounts.
- ❌ Money in one person's Account can be moved by that person alone, so a joint account would be a promise, not a rule.

### A group Account that also carries a Prydd key

- ✅ Prydd could step in when a member loses their key.
- ❌ The settings-change policy that would make the key safe to hold does not write the signer it reports, so the key would either do nothing or need full signer power.

## More Information

- `packages/smart-account/src/group.ts`: the create, setup, payment and decision builders.
- `packages/smart-account/src/group-verify.ts`: what the phone checks before it signs.
- `packages/smart-account/test/group.integration.test.ts`: spending alone, approval, a decline settling in a group of two and counting as a vote in a group of three, and swapping a lost member's key, proven in LiteSVM against the mainnet Squads build.
