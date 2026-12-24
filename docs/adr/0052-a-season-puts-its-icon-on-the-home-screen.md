# 0052: A season puts its icon on the home screen, from a dated list in backend code

**Status:** Proposed
**Date:** 2026-12-24
**Deciders:** Prydd founding team
**Tags:** backend, mobile, appearance

## Context and Problem Statement

The app ships alternate home-screen icons, Christmas ones among them, and a
Consumer picks one in Settings. Prydd wants the icon itself to mark a season
without anyone picking: Santa over Christmas 2026 on every phone still on the
black icon, and black again from 10 January, with no build shipped to take it
off.

## Decision Drivers

- The icon and its end date must change without an app release.
- An icon a Consumer picked is theirs. A season never replaces it.
- An icon a season put on must come off, even on a phone that stays offline.
- The icon changes with nobody tapping, so it must not land in the middle of
  something.
- An idle backend makes no database query
  ([0039](0039-the-backend-is-quiet-while-nobody-uses-the-app.md)).

## Considered Options

1. **A dated list in backend code, served by `GET /app-icon`** - the same shape
   as campaigns ([0050](0050-campaign-pushes-are-a-dated-list-under-the-one-switch.md))
   and notices ([0051](0051-home-notices-come-from-the-server.md)).
2. **Dates compiled into the app**, as the picker's own Christmas window is -
   no server, but moving the end date or pulling the icon needs a store release.
3. **A build whose primary icon is Santa, then another to change it back** -
   two releases tied to dates, and the icon changes when a phone updates rather
   than on a day.

## Decision Outcome

Option 1. A season is an entry in `apps/backend/src/app-icon/icon-seasons.ts`
with an id, an icon, the platforms it reaches, and the time it runs from and
until. Only free icons can be named: a season goes to everybody, and a Plus
icon handed to everybody is no longer a reason to join. The endpoint is
unauthenticated and never cached, like `GET /features`, and the app says which
platform it is so a season can be held back from one.

The app reads it at launch and on return to the foreground and keeps the last
answer. Each answer carries the season's end, so a phone offline past it still
takes the icon off.

### Who gets the icon

- A phone on the black icon gets the season's icon, and remembers that the
  season put it there.
- A phone on any other icon is left alone, a Christmas icon picked by hand
  included. That one stays after the season, as it did before.
- Picking an icon in Settings during a season is the Consumer's answer to it.
  Picking black turns the season down until the next one.
- When the season ends, or its entry is taken out of the list, a phone wearing
  the season's icon goes back to black. A second season that has already
  started takes over directly.

### When the icon changes

Only for a signed-in Consumer who is past the lock and on one of the tabs, so
the change never lands on a sign-up, a send or anything else half done.

- **iOS** changes the icon of the app in front and announces it in an alert of
  its own. The app asks a moment after it is in front, never over a Face ID
  prompt.
- **Android** closes an app whose launcher icon changes under it. The app makes
  the change as it goes to the background, and not when a passkey sheet or a
  permission prompt it raised is what sent it there.

### Consequences

- Moving the end date, changing the icon or pulling it early is a backend
  deploy, with no app release.
- Builds older than the one that first reads `/app-icon` never change their
  icon.
- iOS shows "You have changed the icon for Prydd" once when the icon goes on
  and once when it comes off. The app cannot suppress it.
- On Android the app is gone from recents after the change and opens from cold
  the next time, once per change. How a launcher treats a pinned shortcut when
  the icon changes varies by vendor.
- A signed-out phone keeps whichever icon it has until somebody signs in.
- The picker still stops offering Christmas icons after 6 January, on the
  phone's own calendar, while this season runs to 10 January.

## More Information

- Source: `apps/backend/src/app-icon/`, `apps/mobile/utils/iconSeason.ts`,
  `apps/mobile/components/SeasonalIconWatch.tsx`,
  `apps/mobile/contexts/AppearanceContext.tsx`.
- Related: [0050](0050-campaign-pushes-are-a-dated-list-under-the-one-switch.md),
  [0051](0051-home-notices-come-from-the-server.md).
