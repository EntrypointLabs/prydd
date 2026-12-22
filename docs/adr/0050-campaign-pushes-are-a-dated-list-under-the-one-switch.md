# 0050: Campaign pushes are a dated list in code, sent under the one notifications switch

**Status:** Accepted
**Date:** 2026-12-22
**Deciders:** Prydd founding team
**Tags:** backend, mobile, notifications, marketing

## Context and Problem Statement

Push only ever carried notices about something that happened to the Account:
money in, a Payment made, a settings change, an approval waiting. Prydd also
wants to reach Consumers the way other money apps do: a greeting at Christmas and
New Year, the naira rate on a Friday, a nudge toward Earn for dollars sitting
idle. The first of these has to go out on Christmas Eve 2026, three days after
the decision.

The pieces were already there: Expo tokens in `push_devices`, the `PushSender`
seam ([0029](0029-push-is-the-load-bearing-channel-for-staged-changes.md)) and one
`users.notifications_enabled` switch whose sheet in the app reads "Get notified
about receiving assets, product updates and more". What was missing was who a
campaign may reach, where campaigns are written down, and something that sends
them on time without keeping an idle database awake
([0039](0039-the-backend-is-quiet-while-nobody-uses-the-app.md)).

## Decision Drivers

- Live before Christmas Eve, so no new app build can be a prerequisite.
- Apple's review rule 4.5.4 asks for opt-in wording and an in-app way out for
  promotional pushes.
- A send must never repeat: a second copy of a greeting is worse than a missing
  one.
- An hour with nothing to send must make no database query.
- Words that quote a figure (an Earn rate, a naira rate) must match what the app
  shows that day.

## Considered Options

1. **A dated list in code under the existing switch** - campaigns are entries in
   `apps/backend/src/campaigns/campaign-calendar.ts`, sent hourly to everyone
   with `notifications_enabled` on.
2. **A second "Offers and updates" switch** - campaigns honour their own switch,
   on by default, so money alerts survive muting campaigns.
3. **A second switch, off until the Consumer says yes** - the strictest reading of
   4.5.4.
4. **A console page for writing and scheduling campaigns** - no deploy per
   campaign.

## Decision Outcome

Chosen option: **"A dated list in code under the existing switch"**, because it
reaches every Consumer who has notifications on by Christmas Eve with no app
release, and a campaign is a reviewed change like any other.

### How a send works

`CampaignSender.tick` runs at the top of every hour (UTC). It works out what is
due from the calendar in memory: a one-off whose time has come within the last
three hours, or the latest occurrence of a series. Nothing due means no query to
Postgres or Redis. Times are Lagos wall-clock, which is UTC+1 all year, and every
time in the calendar falls on the hour; a spec enforces it.

A due send is claimed with `SET push-campaign:<id> NX EX 7d` before anything goes
out, and the claim is never given back, so a send is at most once even across
restarts and instances. A claim only has to outlive the three-hour late window,
which is what an expiring Redis key is for. The sender then reads the live
figures (`EarnService.offer()`, the NGN quote from `FX_QUOTE_PROVIDER`), lets the
campaign compose its words or decline to go out, resolves the audience, pushes,
and forgets tokens the provider called dead. Each send logs one
`campaign.sent id=... people=... devices=...` line.

An Earn campaign does not go out while Earn is not taking deposits; without a
readable rate it goes out with the number left out. The naira rate does not go
out without a rate. A series occurrence gives way to a one-off within 24 hours
of it.

Every push carries `data.kind = "campaign"`, `data.reference` set to the send's
id, and optionally `data.screen` (`earn` today). The app opens that screen, or
home for a screen it does not know, and counts the tap as `notification_opened`
with `campaign` set to the send's id.

`PUSH_CAMPAIGNS_ENABLED` is unset by default, which means on in production and
off everywhere else, so a laptop or CI run with real tokens in its database
never greets anyone. Setting it to `false` in production stops every campaign
without a deploy.

### Consequences

- ✅ **Good:** Christmas and New Year reach everyone with notifications on, on
  the builds already installed.
- ✅ **Good:** A campaign is a dated, reviewed diff; the copy rules (no dashes,
  no crypto words, lock-screen length) are checked by a spec.
- ✅ **Good:** Idle hours cost nothing; the database wakes only in the hour a
  campaign goes out.
- ⚠️ **Bad:** A Consumer cannot mute campaigns and keep money alerts. Turning
  notifications off loses both.
- ⚠️ **Bad:** Promotional pushes rest on the sheet's "product updates and more"
  wording rather than a dedicated opt-in, which is a weaker reading of 4.5.4.
- ⚠️ **Bad:** The server does not know which country a phone is in, so the
  Friday naira rate reaches everyone with notifications on, not only Nigerian
  phones.
- ⚠️ **Bad:** At most once means a send that fails halfway is lost, not retried.
- ⚠️ **Bad:** A tick missed by a deploy delays a send by up to an hour; one that
  misses the three-hour window is dropped.

## Pros and Cons of the Options

### A dated list in code under the existing switch

- ✅ Ships with no app release.
- ✅ Reviewed like code; figures read live.
- ❌ No way to mute campaigns alone.

### A second switch, on by default

- ✅ Money alerts survive muting campaigns.
- ❌ Needs an app release for the switch to be reachable.

### A second switch, off until yes

- ✅ Strictest compliance.
- ❌ Reaches nobody until a new build is out and Consumers opt in.

### A console page

- ✅ No deploy per campaign.
- ❌ Days more work; not ready for Christmas.

## More Information

- Source: `apps/backend/src/campaigns/` (`campaign-calendar.ts`,
  `campaign-sender.service.ts`, `campaign-recipients.ts`),
  `apps/backend/src/earn/earn.service.ts` (`offer`, `usdcBalances`),
  `apps/mobile/hooks/usePushRegistration.ts` (`CAMPAIGN_SCREENS`).
- Related: [0029](0029-push-is-the-load-bearing-channel-for-staged-changes.md),
  [0039](0039-the-backend-is-quiet-while-nobody-uses-the-app.md).
