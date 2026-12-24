import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { useSegments } from "expo-router";

import { useAppearance } from "@/contexts/AppearanceContext";
import { useAppLock } from "@/contexts/AppLockContext";
import { useAuth } from "@/contexts/AuthContext";
import { useIconSeason } from "@/hooks/useIconSeason";
import { iconSeasonChange } from "@/utils/iconSeason";
import { isSystemPromptOpen } from "@/utils/systemPrompt";

/**
 * How long after the app is in front and unlocked before iOS is asked. Face ID
 * holds the app inactive for a moment after it has answered, and iOS refuses
 * an icon change from an app that is not active.
 */
const SETTLE_MS = 1000;

/**
 * Puts the running season's icon on the home screen, and puts back the icon
 * that was there when the season is over. Nobody taps anything, so the moment
 * is chosen with care.
 *
 * Either way it waits for a signed-in Consumer who is past the lock and on one
 * of the tabs, so it never lands on a sign-up, a send or anything else half
 * done.
 *
 * iOS only changes the icon of the app in front, and says so in an alert of
 * its own. It is asked a moment after the app is in front, never over a Face
 * ID prompt.
 *
 * Android closes an app whose launcher icon changes under it. There the change
 * is made as the app goes to the background, where a closed screen is one
 * nobody was looking at, and not while a passkey sheet or permission prompt
 * the app raised is what sent it there.
 */
export function SeasonalIconWatch() {
  const answer = useIconSeason();
  const { icon, iconChosenAt, iconSeason, iconBeforeSeason, setSeasonalIcon } =
    useAppearance();
  const { isLocked } = useAppLock();
  const signedIn = useAuth().isAuthenticated === true;
  const onTabs = (useSegments() as string[])[0] === "(tabs)";
  const [appState, setAppState] = useState(AppState.currentState);
  const switching = useRef(false);

  useEffect(() => {
    const sub = AppState.addEventListener("change", setAppState);
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!answer || !signedIn || isLocked || !onTabs) return;

    const follow = () => {
      if (switching.current || isSystemPromptOpen()) return;
      const change = iconSeasonChange(
        { icon, iconChosenAt, iconSeason, iconBeforeSeason },
        answer.season,
        Date.now()
      );
      if (!change) return;
      switching.current = true;
      setSeasonalIcon(change)
        // A refusal is not worth a word to the Consumer. Nothing was
        // recorded, so the next return to the app asks again.
        .catch(() => {})
        .finally(() => {
          switching.current = false;
        });
    };

    if (Platform.OS === "android") {
      if (appState === "background") follow();
      return;
    }

    if (appState !== "active") return;
    const timer = setTimeout(() => {
      if (AppState.currentState === "active") follow();
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [
    answer,
    signedIn,
    isLocked,
    onTabs,
    appState,
    icon,
    iconChosenAt,
    iconSeason,
    iconBeforeSeason,
    setSeasonalIcon,
  ]);

  return null;
}
