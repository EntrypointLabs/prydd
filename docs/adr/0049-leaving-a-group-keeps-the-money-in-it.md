# 0049: A member can leave a group, and the money stays in it

**Status:** Proposed
**Date:** 2026-12-17
**Deciders:** Founder, engineering
**Tags:** groups, solana, backend, mobile

## Context and Problem Statement

ADR 0048 fixed a group's members when it is made. People drop out of trips and joint accounts end, and a member who stops using a group still holds a key that approves its payments and still counts against their limit of ten groups.

Leaving raises three questions: what happens to the money, who has to agree, and what a group of two does, since every change to a group needs two signatures.

## Decision Drivers

- Follow the rules Wise's group spending already teaches: a member who leaves loses access to the money, and nothing is refunded.
- No single key can move group money above a member's own limit, and leaving must not open a way around that.
- The fewest steps for the person leaving and for the people staying.

## Considered Options

1. **The money stays, and one other member confirms**, with the change taking effect after the 24-hour lock.
2. **Pay the leaver a share on the way out.**
3. **Let the other members decline a leave.**

## Decision Outcome

Chosen option: **"The money stays, and one other member confirms"**, because it is the only option where leaving moves no money, so it cannot be used to take more than the leaver could already spend.

- Leaving is one settings change on the group's Account: remove the leaver's key, remove their daily limit, and set the shared policy to the members who stay. The leaver signs the request, one other member confirms it, and it takes effect 24 hours after the confirmation.
- The others can only confirm. Nobody can refuse a leave.
- Until it takes effect, the leaver can still pay within their own limit. A leaver who wants money out asks for a payment to themselves first, as on Wise.
- Changing the shared policy voids every payment still waiting for approval. They show as cancelled, and their rent goes back to the fee payer. Each is settled from the chain rather than written off, because one of them may have been sent just before the leave took effect. An approval sends the payment and closes its proposal together, so when the proposal is gone, its history on chain says whether it was sent. While the history cannot say, the payment stays waiting, and its history is read again less and less often, because anyone can pad it with transactions of their own.
- A seat is not reused. A group made for three that now has two still works out its policy addresses from three.
- Once the lock has run, whichever member's phone gets there first finishes the leave in the background, the leaver's included, without asking anyone: everyone involved has already agreed.
- A group of two cannot drop below the two signatures every change needs. Either member can close it, but only once it is empty, and closing it takes no signature. Every payment still waiting is settled from the chain first, however recently its history was read. One that is still open on chain, or whose history cannot say, stays waiting: closing changes nothing on chain, so calling it cancelled would be untrue. It shows again if the group reopens, where the other member can decline it. The close screen says so. Nothing prepared before the close can be sent through Prydd after it.
- Money can still reach a closed group, sent as it was closing or long after, and only its members can move it. When one of them who took part next opens Prydd and it holds anything, it opens again for both.
- Before confirming or finishing, the phone reads the staged change from the chain and checks it is exactly this member leaving. It also checks that the member list it was given is the group's signers on chain, so a list from anywhere else cannot add a key to the shared policy. For the same reason it reads the leaver's limit and the shared policy, and checks the limit belongs to the leaver alone, so a leave cannot remove someone else's limit and leave the leaver's behind.
- Prydd pays the rent to stage a leave and gets it back about a day after it is over. A member can have three in one group, or five across all their groups, come to nothing in 24 hours before being asked to wait. Each is counted before Prydd signs it, so many sent at once cannot pass the limit together.
- Opening a group costs Prydd rent it never gets back, and an empty group can be closed freely, so a Consumer can start up to ten groups in 30 days, closed ones included.

### Consequences

- ✅ **Good:** Nobody is stuck in a group, and no money moves as a side effect of leaving.
- ✅ **Good:** One tap to ask, one to confirm, and nothing for anyone to finish by hand.
- ⚠️ **Bad:** A leaver who forgets to ask for their share loses it to the group. The leave screen says so before they confirm.
- ⚠️ **Bad:** Leaving cancels everyone's waiting payments, not only the leaver's, so those have to be asked for again.
- ⚠️ **Bad:** A closed group's Account stays on chain with both keys. It is empty when it closes, but anyone who sends money to it afterwards opens it again.

## Pros and Cons of the Options

### The money stays, and one other member confirms

- ✅ Leaving moves no money, so it is no route around the daily limits.
- ✅ Matches what Wise users expect.
- ❌ The leaver has to remember to ask for their share first.

### Pay the leaver a share on the way out

- ✅ Nobody loses money by forgetting.
- ❌ Nothing on chain says whose money is whose: deposits and spending are pooled, so any split would be Prydd's guess, and paying it out above the leaver's limit needs a second approval anyway.

### Let the other members decline a leave

- ✅ A group could hold a member to a commitment.
- ❌ Keeping someone's key in a group they want out of protects no one: a member held in against their will still approves nothing.

## More Information

- `packages/smart-account/src/group.ts`: `groupLeaveActions`, `buildLeaveGroup`, `buildConfirmLeave` and `buildFinishLeave`.
- `packages/smart-account/src/group-verify.ts`: the phone's checks on the request, the confirmation and the finish.
- `packages/smart-account/test/group.integration.test.ts`, proven in LiteSVM: a member leaving with the money kept, waiting payments voided and their rent returned, the leaver finishing their own leave, a five-member leave fitting one transaction, and a group of two refusing to shrink. Updating the shared policy has to come before removing the leaver's limit in the same change; the other order fails the program's balance check.
- Wise's group spending help pages, on what happens to money when someone leaves a group.
