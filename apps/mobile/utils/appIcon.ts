import {
  getAppIconName,
  setAlternateAppIcon,
  supportsAlternateIcons,
} from "expo-alternate-app-icons";

import type { AppIconChoice } from "@/contexts/AppearanceContext";

/** Each choice's name under `expo-alternate-app-icons` in app.json. */
const ALTERNATE_NAMES: Record<Exclude<AppIconChoice, "black">, string> = {
  white: "White",
  snow: "Snow",
  santa: "Santa",
  silver: "Silver",
  chrome: "Chrome",
  midnight: "Midnight",
  frost: "Frost",
};

/**
 * Switches the home-screen icon. Black is the app's primary icon, so choosing
 * it resets to the default rather than naming an alternate.
 */
export async function applyAppIcon(choice: AppIconChoice): Promise<void> {
  if (!supportsAlternateIcons) {
    throw new Error("This device can't change the app icon");
  }
  const name = choice === "black" ? null : ALTERNATE_NAMES[choice];
  try {
    await setAlternateAppIcon(name);
  } catch (error) {
    // iOS can switch the icon and still report a failure when it cannot show
    // its "You have changed the icon" alert, as on the simulator. What the
    // home screen shows is what counts.
    if (getAppIconName() !== name) throw error;
  }
}
