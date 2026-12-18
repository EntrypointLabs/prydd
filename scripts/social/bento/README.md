# Daily "what shipped" image

Turns one day's merged work into a 1100×615 bento image (saved at 2×, 2200×1230) for an X post.

```bash
node scripts/social/bento/render.mjs scripts/social/bento/days/YYYY-MM-DD.json
BENTO_BOTH=1 node scripts/social/bento/render.mjs scripts/social/bento/days/YYYY-MM-DD.json   # both variants
```

Output goes to `out/YYYY-MM-DD-<variant>.png`. Needs Chrome or Chromium (`CHROME_PATH` to override).

## What goes on the image

Only things a user or merchant would call new: features, and tangible additions, even small ones (an Explorer link on a receipt counts).

Leave out:

- Bug fixes. If it was supposed to work and didn't, fixing it is not news. A wrong total that now adds up correctly is a fix, not a feature.
- Refactors, CI, tests, dependency bumps, internal tooling, migrations.

Hardening that shows care for users' money does belong, framed as what the user gets (for example, every checkout transaction is checked before you sign).

Use 4 or 5 cards. The biggest feature of the day goes in `hero`. On a day with fewer than 4 cards' worth, skip the post rather than pad it.

## Bright or dark

Set `"variant"` in the day file.

- `bright` (coral, mint, sky, grey, black; bold headlines, no body text): consumer features and playful additions.
- `dark` (black and charcoal, one pale yellow card, one white card; headline plus one line): security, money movement, merchant and serious changes.

## Day file

```json
{
  "variant": "bright",
  "tweet": "…",
  "cards": [
    {
      "slot": "a",
      "title": ["Two", "lines"],
      "body": "One short line.",
      "art": "../../../apps/mobile/assets/illustrations/<name>.webp"
    },
    { "slot": "b", "title": ["…"], "body": "…", "pill": "Button label" },
    { "slot": "hero", "title": ["…"], "body": "…", "art": "…" },
    { "slot": "c", "title": ["…"], "body": "…", "art": "…" },
    {
      "slot": "d",
      "title": ["…"],
      "body": "…",
      "chips": [{ "label": "…", "addr": "…" }],
      "ghost": "Big faded text"
    }
  ]
}
```

Slots: `a` and `b` stack in the left column, `hero` is the full-height middle card, `c` and `d` stack on the right. With 4 cards, leave out `c` and `d` takes the whole right column. Art comes from `apps/mobile/assets/illustrations/`; `b` suits a `pill`, `d` suits `chips` (dark) and `ghost` text (bright).
