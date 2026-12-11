import { router, usePathname } from "expo-router";

import { offerInviteFromHome } from "@/utils/offerInvite";
import { AccountSetupModal } from "@/components/ui/organisms/modals/AccountSetupModal";
import { useAccountSetup } from "@/hooks/useAccountSetup";
import { useAccountSetupStatus } from "@/hooks/useAccountSetupStatus";
import { useAccount } from "@/hooks/useAccount";
import { useDeviceNeedsRestore } from "@/hooks/useDeviceNeedsRestore";
import { useAuth } from "@/contexts/AuthContext";

/** Where the reminder belongs: the screen a Consumer lands on and returns to. */
const HOME = "/";

/**
 * Finishes an Account the Consumer left half-built.
 *
 * Not dismissable. Until setup runs there is no Account at all: no vault, no
 * three signers, and no recovery signer, so Home would show a balance that
 * cannot load and a card with nothing to spend. A failure offers a retry.
 *
 * The one exception is a phone that is not one of the Account's signers, such
 * as a replacement phone signing in to an Account whose setup was cut short.
 * Setup needs this phone's key and would fail on every retry, so the sheet
 * steps aside and Home's recovery banner takes over.
 */
export function AccountSetupReminder() {
  const { data: status } = useAccountSetupStatus();
  const { email } = useAuth();
  const { stage, error, run } = useAccountSetup();
  const { data: account } = useAccount();
  const { data: restore } = useDeviceNeedsRestore();
  const pathname = usePathname();

  const atHome = pathname === HOME;
  const unfinished = status?.finished === false;

  const finish = async () => {
    // The Account's recovery signer is anchored on the Consumer's address, so
    // with none on file there is nothing setup can do but fail. Ask for the
    // address instead; that screen builds the Account once it has one.
    if (!email) {
      router.push("/add-email");
      return;
    }
    if (await run()) await offerInviteFromHome();
  };

  if (!atHome || !unfinished) return null;
  if (account && (restore === undefined || restore.needsRestore)) return null;

  return (
    <AccountSetupModal
      visible
      stage={stage}
      error={error}
      onStart={finish}
      onRetry={finish}
    />
  );
}
