import { defineConfig } from "eslint/config";
import expoConfig from "eslint-config-expo/flat.js";
import prettierConfig from "eslint-config-prettier";

// Two of the three style rules in docs/adr/0006-lint-enforcement-policy.md.
// The third, inline `style={{...}}` objects, is not on: about 130 call sites
// still pass one without an ADR-0004 marker, most of them run-time values.
const noStyleSheetCreate = {
  selector:
    "CallExpression[callee.object.name='StyleSheet'][callee.property.name='create']",
  message:
    "Use NativeWind className instead of StyleSheet.create. See apps/mobile/STYLE.md.",
};
const noUseThemeColor = {
  selector: "ImportDeclaration[source.value=/useThemeColor/]",
  message:
    "useThemeColor is removed. Use NativeWind tokens (bg-background, text-foreground, etc.).",
};

export default defineConfig([
  ...expoConfig,
  prettierConfig,
  {
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@expo/vector-icons",
              message:
                "Import one set, e.g. @expo/vector-icons/Ionicons. The package root bundles every icon font.",
            },
          ],
        },
      ],
      "no-restricted-syntax": ["error", noStyleSheetCreate, noUseThemeColor],
    },
  },
  {
    // The type presets and the sign-in backdrop still build their styles in JS.
    files: [
      "components/ui/atoms/ThemedText.tsx",
      "components/ui/molecules/AuthAtmosphere.tsx",
    ],
    rules: {
      "no-restricted-syntax": ["error", noUseThemeColor],
    },
  },
  {
    ignores: ["node_modules/", ".expo/", "dist/", "android/", "ios/"],
  },
]);
