import { defineConfig } from "eslint/config";
import expoConfig from "eslint-config-expo/flat.js";
import prettierConfig from "eslint-config-prettier";

import inlineStyleMarker from "./eslint-rules/inline-style-marker.js";

// The three style rules in docs/adr/0006-lint-enforcement-policy.md. The inline
// `style={{...}}` rule is a local one because no-restricted-syntax cannot read
// the comment that carries the exception marker.
const local = { rules: { "inline-style-marker": inlineStyleMarker } };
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
    plugins: { local },
    rules: {
      "local/inline-style-marker": "error",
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
