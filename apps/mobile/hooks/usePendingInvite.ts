import { useEffect } from "react";
import { usePathname } from "expo-router";

import { useAccountSetupStatus } from "@/hooks/useAccountSetupStatus";
import { useAuth } from "@/contexts/AuthContext";
import { resumePendingInvite } from "@/utils/offerInvite";

/** Long enough for Home to settle and for a link-opened page to mount first. */
const SETTLE_MS = 1200;

/** Offers a code an invite link saved, once the Account is set up. */
export function usePendingInvite(): void {
  const { isAuthenticated } = useAuth();
  const { data: status } = useAccountSetupStatus();
  // Only while Home is the screen on top, so it never lands over the invite
  // step or any other page.
  const atHome = usePathname() === "/";
  const ready = atHome && isAuthenticated === true && status?.finished === true;

  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => void resumePendingInvite(), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [ready]);
}
