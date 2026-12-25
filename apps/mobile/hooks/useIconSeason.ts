import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQuery } from "@tanstack/react-query";
import { Platform } from "react-native";

import { apiClient } from "@/utils/apiClient";
import { loadIconSeason, type IconSeasonAnswer } from "@/utils/iconSeason";

/**
 * The season the server is running for this phone, read at launch and again
 * when the app returns to the foreground after a minute away, as the feature
 * switches are. Null until this phone has heard from the server at least once.
 */
export function useIconSeason(): IconSeasonAnswer | null {
  const { data } = useQuery({
    queryKey: ["app-icon"],
    queryFn: () =>
      loadIconSeason(() => apiClient.getAppIcon(Platform.OS), AsyncStorage),
    staleTime: 60_000,
  });
  return data ?? null;
}
