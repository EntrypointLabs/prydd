import React from "react";
import { KeyboardAvoidingView, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { WithScreenTheme } from "@/components/WithScreenTheme";
import { AuthAtmosphere } from "@/components/ui/molecules/AuthAtmosphere";
import { InviteCodeStep } from "@/components/ui/organisms/InviteCodeStep";
import { AUTH_BRAND_BLUE, AUTH_CANVAS } from "@/constants/Colors";

/**
 * The last step of sign-up, opened the moment Account setup succeeds and
 * before Home is shown, on the same canvas as the steps before it.
 */
function WelcomeInviteScreen() {
  const insets = useSafeAreaInsets();
  const done = () => router.dismissTo("/(tabs)");

  return (
    <View
      className="flex-1"
      // DYNAMIC-COLOR (sign-in colour from Colors.ts)
      style={{ backgroundColor: AUTH_CANVAS }}
    >
      <AuthAtmosphere variant="quiet" />
      <KeyboardAvoidingView
        className="flex-1"
        behavior="padding"
        // The bottom padding already clears the home indicator; over the
        // keyboard that inset would show as a gap.
        keyboardVerticalOffset={-insets.bottom}
      >
        <View
          className="flex-1 px-8"
          // MEASURED-LAYOUT (safe-area insets)
          style={{
            paddingTop: insets.top + 8,
            paddingBottom: Math.max(insets.bottom, 16) + 8,
          }}
        >
          <InviteCodeStep onDone={done} />
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

export default WithScreenTheme(WelcomeInviteScreen, {
  backgroundColor: AUTH_CANVAS,
  textColor: "#FFFFFF",
  primaryColor: AUTH_BRAND_BLUE,
});
