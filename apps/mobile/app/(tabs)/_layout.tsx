import { Tabs } from "expo-router";
import React from "react";
import { AccountSetupReminder } from "@/components/AccountSetupReminder";
import { DeviceRotationRunner } from "@/components/DeviceRotationRunner";
import { PrimaryRotationRunner } from "@/components/PrimaryRotationRunner";
import { PendingChangeNotice } from "@/components/PendingChangeNotice";
import { RecoveryChangeRunner } from "@/components/RecoveryChangeRunner";
import { SpendingLimitChangeRunner } from "@/components/SpendingLimitChangeRunner";
import { OtherAssetsRunner } from "@/components/OtherAssetsRunner";
import { SwapAccessRunner } from "@/components/SwapAccessRunner";
import { HomeTour } from "@/components/tour/HomeTour";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { CustomTabBar } from "@/components/ui/organisms/CustomTabBar";

export default function TabLayout() {
  return (
    <ProtectedRoute>
      <Tabs
        tabBar={(props) => <CustomTabBar {...props} />}
        screenOptions={{
          headerShown: false,
          // No `freezeOnBlur`. A frozen tab suspends, React 19 retries a
          // suspended boundary at once, and with two tabs frozen the retries
          // feed each other: hundreds of empty commits a second, for seconds.
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: "Home",
          }}
        />
        <Tabs.Screen
          name="history"
          options={{
            title: "Activity",
          }}
        />
        <Tabs.Screen
          name="settings"
          options={{
            title: "Settings",
          }}
        />
      </Tabs>
      <HomeTour />
      <AccountSetupReminder />
      <DeviceRotationRunner />
      <PrimaryRotationRunner />
      <PendingChangeNotice />
      <RecoveryChangeRunner />
      <SpendingLimitChangeRunner />
      <SwapAccessRunner />
      <OtherAssetsRunner />
    </ProtectedRoute>
  );
}
