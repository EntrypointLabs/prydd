const { withAndroidManifest } = require("expo/config-plugins");

/**
 * expo-alternate-app-icons copies every deep-link intent filter onto each
 * launcher alias. MainActivity already declares them, so Android sees two
 * handlers inside the same app and shows an "Open with" chooser for every
 * xend:// and prydd.co link. The aliases only need MAIN/LAUNCHER to swap icons.
 */
const isLauncherFilter = (filter) =>
  filter.action?.some(
    (a) => a.$["android:name"] === "android.intent.action.MAIN"
  ) &&
  filter.category?.some(
    (c) => c.$["android:name"] === "android.intent.category.LAUNCHER"
  );

module.exports = function withLauncherOnlyIconAliases(config) {
  return withAndroidManifest(config, (config) => {
    const application = config.modResults.manifest.application?.[0];
    for (const alias of application?.["activity-alias"] ?? []) {
      if (alias.$["android:targetActivity"] !== ".MainActivity") continue;
      alias["intent-filter"] = (alias["intent-filter"] ?? []).filter(
        isLauncherFilter
      );
    }
    return config;
  });
};
