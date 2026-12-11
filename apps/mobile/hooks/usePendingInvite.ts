import { useEffect } from "react";

import { useAccountSetupStatus } from "@/hooks/useAccountSetupStatus";
import { useAuth } from "@/contexts/AuthContext";
import { resumePendingInvite } from "@/utils/offerInvite";

/** Long enough for Home to settle and for a link-opened page to mount first. */
const SETTLE_MS = 1200;

/** Offers a code an invite link saved, once the Account is set up. */
export function usePendingInvite(): void {
  const { isAuthenticated } = useAuth();
  const { data: status } = useAccountSetupStatus();
  const ready = isAuthenticated === true && status?.finished === true;

  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => void resumePendingInvite(), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [ready]);
}
