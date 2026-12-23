import { RuleTester, type Linter } from "eslint";
// @ts-expect-error The preset ships no type declarations.
import expoConfig from "eslint-config-expo/flat.js";

import rule from "../inline-style-marker";

// The parser the app is linted with, taken from the preset so the tests cannot
// drift onto a different copy of it.
const parser = (expoConfig as Linter.Config[]).find(
  (entry) => entry.languageOptions?.parser
)?.languageOptions?.parser;

if (!parser) throw new Error("eslint-config-expo no longer sets a parser");

const tester = new RuleTester({ languageOptions: { parser } });

const tsx = (name: string, code: string) => ({
  name,
  code,
  filename: "Component.tsx",
});

const flagged = (name: string, code: string) => ({
  ...tsx(name, code),
  errors: [{ messageId: "missingMarker" }],
});

const MARKERS = [
  "REANIMATED-EXCEPTION",
  "MEASURED-LAYOUT",
  "DYNAMIC-COLOR",
  "PLATFORM-SHADOW",
  "GESTURE-DRIVEN",
  "NO-CLASSNAME",
];

tester.run("inline-style-marker", rule, {
  valid: [
    tsx("an element with no style prop", `<View className="flex-1" />`),
    tsx(
      "a style that is a reference",
      `<Animated.View style={animatedStyle} />`
    ),
    tsx(
      "an array of references",
      `<Animated.View style={[styles.fill, animatedStyle]} />`
    ),
    tsx(
      "a choice between references",
      `<View style={raised ? styles.raised : undefined} />`
    ),
    tsx(
      "an object handed to a call, which decides what it becomes",
      `<View style={Platform.select({ ios: shadow, android: { elevation: 4 } })} />`
    ),
    tsx(
      "another prop whose name ends in Style",
      `<ScrollView contentContainerStyle={{ gap: 8 }} />`
    ),
    ...MARKERS.map((marker) =>
      tsx(
        `${marker} on the line above the prop`,
        `<View
          // ${marker}
          style={{ height }}
        />`
      )
    ),
    tsx(
      "a marker followed by its reason in brackets",
      `<View
        // MEASURED-LAYOUT (safe-area inset)
        style={{ paddingTop: insets.top + 8 }}
      />`
    ),
    tsx(
      "a marker followed by its reason after a colon",
      `<View
        // MEASURED-LAYOUT: the fade starts at the middle of the row.
        style={{ left: fadeFrom }}
      />`
    ),
    tsx(
      "two markers on one line",
      `<View
        // MEASURED-LAYOUT + PLATFORM-SHADOW (sits under the row that opened it)
        style={[MENU_SHADOW, { top, left }]}
      />`
    ),
    tsx(
      "a marker on the first line of a longer comment",
      `<View
        // DYNAMIC-COLOR (per-screen theme)
        // The border is drawn inside the box so it does not grow past the
        // button beside it.
        style={[{ borderColor, backgroundColor }, style]}
      />`
    ),
    tsx(
      "a marker in a block comment",
      `<View
        /* PLATFORM-SHADOW */
        style={{ elevation: 6 }}
      />`
    ),
    tsx(
      "a marker in a block comment that runs over several lines",
      `<View
        /*
         * PLATFORM-SHADOW: lifts the pill off same-coloured content.
         */
        style={{ elevation: 6 }}
      />`
    ),
    tsx(
      "a JSX comment above an element written on one line",
      `<View>
        {/* MEASURED-LAYOUT (safe-area inset) */}
        <View className="px-5" style={{ paddingTop: insets.top + 8 }} />
      </View>`
    ),
    tsx(
      "a comment above the element a component returns",
      `function Screen() {
        return (
          // MEASURED-LAYOUT (safe-area inset)
          <View className="flex-1" style={{ paddingTop: insets.top }} />
        );
      }`
    ),
    tsx(
      "a marked object inside a conditional",
      `<Typography
        // DYNAMIC-COLOR (caller-provided)
        style={color ? { color } : undefined}
      />`
    ),
  ],

  invalid: [
    flagged("an object with fixed values", `<View style={{ flex: 1 }} />`),
    flagged(
      "an object with run-time values",
      `<View style={{ width: size, height: size }} />`
    ),
    flagged("an empty object", `<View style={{}} />`),
    flagged(
      "an object inside an array",
      `<Animated.View style={[{ width, height }, cardStyle]} />`
    ),
    flagged(
      "an object spread into an array",
      `<View style={[...[{ width }], other]} />`
    ),
    flagged(
      "an object on one side of a conditional",
      `<Typography style={color ? { color } : undefined} />`
    ),
    flagged(
      "an object after a logical operator",
      `<View style={pressed && { opacity: 0.5 }} />`
    ),
    flagged(
      "a conditional object inside an array",
      `<View style={[base, below ? { top } : { bottom }]} />`
    ),
    flagged(
      "an object under a type assertion",
      `<View style={{ width } as ViewStyle} />`
    ),
    flagged(
      "an object under satisfies",
      `<View style={{ width } satisfies ViewStyle} />`
    ),
    {
      ...tsx(
        "several objects in one prop",
        `<View style={[{ width }, { height }]} />`
      ),
      errors: [{ messageId: "missingMarker", line: 1, column: 7 }],
    },
    flagged(
      "a comment that names no marker",
      `<ScrollView
        // Shrink to the cards so the column can centre them.
        style={{ flexGrow: 0 }}
      />`
    ),
    flagged(
      "a marker with extra letters",
      `<View
        // MEASURED-LAYOUTS
        style={{ height }}
      />`
    ),
    flagged(
      "a marker that is spelt differently",
      `<View
        // DYNAMIC-COLOUR
        style={{ backgroundColor: tint }}
      />`
    ),
    flagged(
      "a marker in lower case",
      `<View
        // measured-layout
        style={{ height }}
      />`
    ),
    flagged(
      "a marker with another prop between it and the style",
      `<View
        // MEASURED-LAYOUT (safe-area inset)
        className="px-5"
        style={{ paddingTop: insets.top + 8 }}
      />`
    ),
    flagged(
      "a marker with a blank line under it",
      `<View
        // MEASURED-LAYOUT (safe-area inset)

        style={{ paddingTop: insets.top + 8 }}
      />`
    ),
    flagged(
      "a marker trailing the prop above",
      `<View
        onLayout={measure} // MEASURED-LAYOUT
        style={{ height }}
      />`
    ),
    flagged(
      "a marker trailing the style itself",
      `<View
        style={{ height }} // MEASURED-LAYOUT
      />`
    ),
    {
      ...tsx(
        "a marker above one element does not cover the next",
        `<View>
          <View
            // MEASURED-LAYOUT (safe-area inset)
            style={{ paddingTop: insets.top }}
          />
          <View style={{ paddingBottom: insets.bottom }} />
        </View>`
      ),
      errors: [{ messageId: "missingMarker", line: 6 }],
    },
  ],
});
