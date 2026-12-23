# 0052: A sixth inline-style marker, `NO-CLASSNAME`, for what a class cannot reach

**Status:** Accepted
**Date:** 2026-12-23
**Deciders:** Product owner and implementation review
**Tags:** mobile, styling, lint

## Context and Problem Statement

[ADR-0004](./0004-inline-style-exceptions.md) allows an inline `style` object in `apps/mobile` only under one of five markers, and [ADR-0006](./0006-lint-enforcement-policy.md) has lint enforce it. When that lint rule was written, every inline style in the app had to be given a marker, turned into a class or removed.

Seven of them fit none of the five markers. Their values are fixed, so nothing about them is measured, animated, a run-time colour, a shadow or a gesture. They are inline for a different reason: a class has no way to get there.

- Four sit on components that take no `className` and are not registered with NativeWind's `cssInterop`: `BlurTargetView` (the blur target in `contexts/BlurTargetContext.tsx`), the `Svg` root in `CountryAccountWidget`, and the `GlassView` in `ActionPill` and on the tab bar's add button.
- Three set a font family on text. The `Typography` atom picks its face from the `weight` prop and passes it as an inline style, `style={[{ fontFamily }, style]}`, and an inline style beats a class. So a face outside its seven Inter weights, the Montserrat wordmark face in `EarnGuide` and `FeatureIntro`, can only arrive through `style`. The atom's own line is the third.

## Decision Drivers

- A marker should give the true reason. `MEASURED-LAYOUT` above `{ position: "absolute" }` teaches readers to stop believing markers.
- ADR-0004 already prices a sixth marker at one entry in the lint rule and one ADR.
- Nothing the app renders may change.

## Considered Options

1. **Add a sixth marker, `NO-CLASSNAME`.** It covers a fixed style on a component or a prop that a class cannot reach.
2. **Register the components with `cssInterop` and use classes.** `GlassView`, `BlurTargetView` and `Svg` would each get a line in `apps/mobile/utils/cssInteropSetup.ts`.
3. **Stretch one of the five markers over these sites.**
4. **Silence lint at each site with `eslint-disable-next-line`.**

## Decision Outcome

Chosen option: **"Add a sixth marker, `NO-CLASSNAME`"**, because it is the only option that states the real reason at the call site and changes nothing that renders.

The marker is written like the other five, in the comment on the line above the `style` prop, with the reason in brackets:

```tsx
<GlassView
  glassEffectStyle="regular"
  // NO-CLASSNAME (GlassView takes no className)
  style={[StyleSheet.absoluteFill, { borderRadius: 28 }]}
/>
```

It applies when both of these are true:

- The style would be a class if it could be: its values are fixed. A size or colour that JS works out keeps `MEASURED-LAYOUT` or `DYNAMIC-COLOR`, whatever component it is on. The glass in `components/ui/atoms/Glass.tsx` takes its radius from a prop, so it is `MEASURED-LAYOUT`.
- A class cannot reach the target: the component takes no `className`, or the prop is one that the component sets inline itself.

It is not for a component that only needs a `className` passed through, and it is not a way around converting a fixed style on a `View`.

The two `GestureHandlerRootView style={{ flex: 1 }}` wrappers (the app root and `ActionModal`) were not marked. `flex: 1` is what that component applies when it is given no style, on iOS, Android and web, so the props were deleted.

### Consequences

- ✅ **Good:** every inline style in the app now carries a reason that is true, and lint keeps it that way.
- ✅ **Good:** seven comment lines, no change to any component and no new abstraction.
- ⚠️ **Bad:** this is the easiest marker to reach for when a class "does not seem to work". A reviewer has to check that the component really takes no `className` before accepting it.
- ⚠️ **Bad:** six names to remember instead of five. The lint message lists them.

## Pros and Cons of the Options

### Add a sixth marker

- ✅ True at the call site, and readable by lint.
- ✅ No rendering change.
- ❌ One more name.

### Register the components with `cssInterop`

- ✅ The four component sites could use classes.
- ❌ Registering a component wraps every instance of it in the app, including the liquid glass controls and the blur target, which is a wider change than four comments and would need its own visual check.
- ❌ Does nothing for the font family on `Typography`.

### Stretch an existing marker

- ✅ No new name.
- ❌ The marker would be false at each of these sites.

### `eslint-disable-next-line`

- ✅ Standard ESLint.
- ❌ Says nothing about why, which is the gap ADR-0004 set out to close.

## More Information

- `apps/mobile/eslint-rules/inline-style-marker.js` (the rule and its list of markers)
- `apps/mobile/STYLE.md` (the six markers and how to write them)
- Related: [ADR-0001](./0001-consolidate-on-nativewind-styling.md), [ADR-0004](./0004-inline-style-exceptions.md), [ADR-0006](./0006-lint-enforcement-policy.md), [ADR-0008](./0008-style-cleanup-dependency-policy.md)
