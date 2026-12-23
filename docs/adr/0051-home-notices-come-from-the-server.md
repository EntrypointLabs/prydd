# 0051: Home notices come from the server, as a dated list in code

**Status:** Accepted
**Date:** 2026-12-23
**Deciders:** Prydd founding team
**Tags:** backend, mobile, home

## Context and Problem Statement

The banners on Home are decided inside the app: what needs the Consumer, then
offers such as Wrapped, Earn or a Prydd name. If Prydd has to warn everyone
about something, a scam going round or bank sends being down, a banner written
into the app only reaches people after a store release and an update. Important
words cannot wait for that.

## Decision Drivers

- A notice must reach every installed build without an update.
- It must still show on a launch with no network, once the phone has seen it.
- An idle backend makes no database query
  ([0039](0039-the-backend-is-quiet-while-nobody-uses-the-app.md)), and the app
  asks for notices on every launch.
- Words that go to every Consumer should be reviewed before they go out.

## Considered Options

1. **A dated list in backend code, served by `GET /notices`** - the same shape
   as the campaign calendar
   ([0050](0050-campaign-pushes-are-a-dated-list-under-the-one-switch.md)).
2. **An environment variable holding the notices as JSON** - quicker to change,
   but unreviewed, easy to break with a stray quote, and awkward for paragraphs.
3. **A table and a console page** - no deploy to publish, but a database read on
   every app launch and an admin surface to build and protect.

## Decision Outcome

Option 1. A notice is an entry in `apps/backend/src/notices/notice-list.ts` with
an id, a kind (`security` or `info`), the two banner lines, the paragraphs its
page shows, an optional https link, and the time it runs from and until. The
endpoint is unauthenticated and never cached, like `GET /features`.

The app reads it at launch and on return to the foreground, keeps the last
answer for a launch with no network, and drops any notice it cannot read rather
than failing the lot, so a kind added later does not break older builds. Each
notice carries its end time, so a phone that stays offline past it stops
showing it.

Order on Home: a `security` notice goes ahead of every other banner. An `info`
notice goes after anything that needs the Consumer (a Payment waiting, a pending
change) and ahead of every offer. Wrapped leads the offers.

A notice cannot be dismissed. It goes when its `until` passes or it is taken out
of the list.

### Consequences

- Publishing a notice is a backend deploy, a few minutes, with no app release.
- Builds older than the one that first reads `/notices` never show one. Those
  Consumers are still reached by push.
- The art is chosen by kind from illustrations already in the app. A notice
  cannot bring its own picture.
