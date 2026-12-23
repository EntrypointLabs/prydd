import { useEffect } from "react";
import { Platform } from "react-native";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";

import { router, usePathname } from "expo-router";

import { apiClient } from "@/utils/apiClient";
import { useAuth } from "@/contexts/AuthContext";
import { useUserId } from "@/hooks/useUserId";
import { isOfferingInvite } from "@/utils/offerInvite";
import { useAccountSetupStatus } from "@/hooks/useAccountSetupStatus";
import { getPushToken } from "@/utils/pushDevice";
import { AWAITING_PAYMENTS_KEY } from "@/hooks/useAwaitingPayments";
import { HELD_KEY } from "@/hooks/useHeldPayments";
import { requestPendingChangeReview } from "@/hooks/usePendingChangeAcknowledgement";
import { wasApprovedHere } from "@/utils/heldPayments";
import { requestApproval } from "@/utils/approvalRequests";
import { SEED_DEMO } from "@/utils/devSeed";
import { demoApproval } from "@/utils/devSeedApproval";
import { withSystemPrompt } from "@/utils/systemPrompt";
import { analytics } from "@/utils/analytics";

/**
 * What a notice is about, and where tapping it lands. Mirrors the server's
 * NOTICE_KIND: every notice carries one, because a notification that opens the
 * app and leaves the Consumer to go and find the thing it was about has told
 * them something and then made the finding their problem.
 *
 * An unrecognised kind, and an older notice sent before any of this existed,
 * lands home rather than nowhere.
 */
const DESTINATIONS: Record<string, string> = {
  arrival: "/(tabs)/history",
  security_alert: "/(tabs)",
  pending_change: "/(tabs)",
};

const ARRIVAL_KIND = "arrival";
const PAYMENT_APPROVAL_KIND = "payment_approval";
const PENDING_CHANGE_KIND = "pending_change";
const DEVICE_LINK_KIND = "device_link";
const SCHEDULED_KIND = "scheduled";
const HELD_KIND = "held";
const CAMPAIGN_KIND = "campaign";
const HOME = "/(tabs)";

/**
 * The screens a campaign push may name, mirroring the server's CampaignScreen.
 * A screen this build does not know lands home.
 */
const CAMPAIGN_SCREENS: Record<string, string> = {
  earn: "/earn",
};

function noticeKind(
  notification: Notifications.Notification | undefined
): string | undefined {
  const data = notification?.request.content.data as
    | Record<string, unknown>
    | undefined;
  return typeof data?.kind === "string" ? data.kind : undefined;
}

function noticeReference(
  notification: Notifications.Notification | undefined
): string | undefined {
  const data = notification?.request.content.data as
    | Record<string, unknown>
    | undefined;
  return typeof data?.reference === "string" ? data.reference : undefined;
}

function noticeScreen(
  notification: Notifications.Notification | undefined
): string | undefined {
  const data = notification?.request.content.data as
    | Record<string, unknown>
    | undefined;
  return typeof data?.screen === "string" ? data.screen : undefined;
}

/**
 * A notification that arrives while the Consumer is looking at the app is
 * handled by the in-app toast instead, so the OS banner is suppressed. Two
 * announcements of one payment is worse than either alone.
 *
 * A Payment waiting to be approved is the exception: nothing in the app
 * announces it as it arrives, the home banner and the Activity row only appear
 * on the next poll, and the person it is about is standing at a checkout. That
 * one gets the banner and a sound.
 *
 * So is a payment another phone put on hold: the only time to stop it is while
 * it waits. The phone that approved it already shows it on Home.
 *
 * A campaign has no toast either, so it keeps its banner, but without the
 * sound: a greeting is not worth interrupting someone already in the app.
 */
Notifications.setNotificationHandler({
  handleNotification: (notification) => {
    const kind = noticeKind(notification);
    const needsAttention =
      kind === PAYMENT_APPROVAL_KIND ||
      (kind === HELD_KIND && !wasApprovedHere(noticeReference(notification)));
    return Promise.resolve({
      shouldShowBanner: needsAttention || kind === CAMPAIGN_KIND,
      shouldShowList: true,
      shouldPlaySound: needsAttention,
      shouldSetBadge: false,
    });
  },
});

/**
 * Opens whatever a tapped notification was about.
 *
 * `useLastNotificationResponse` rather than a listener, because the tap that
 * matters most is the one that launched the app from cold: a listener
 * registered during that launch has already missed it. The hook keeps
 * returning that tap until it is cleared, so it is cleared once handled: left
 * in place, a remount or a later launch would open it and count it again.
 */
export function useNotificationRouting() {
  const response = Notifications.useLastNotificationResponse();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!response) return;
    Notifications.clearLastNotificationResponse();
    const kind = noticeKind(response.notification);
    const campaign =
      kind === CAMPAIGN_KIND
        ? noticeReference(response.notification)
        : undefined;
    analytics.track("notification_opened", {
      kind: kind ?? "unknown",
      ...(campaign ? { campaign } : {}),
    });

    // The approval takeover sits above every screen, so there is nowhere to
    // navigate: name the Payment and let it come forward once the list (fetched
    // before this Payment existed) catches up.
    if (kind === PAYMENT_APPROVAL_KIND) {
      void queryClient.invalidateQueries({ queryKey: AWAITING_PAYMENTS_KEY });
      const reference = noticeReference(response.notification);
      if (reference) {
        if (SEED_DEMO) demoApproval.request(reference);
        requestApproval(reference);
      }
      return;
    }

    // The review lives on the home screen and is what a staged change is
    // about. Asked for, so it opens even on the phone that staged the change
    // and even after the alarm was swiped away: someone who tapped the notice
    // wants to see the change, whichever phone they are holding.
    if (kind === PENDING_CHANGE_KIND) {
      void requestPendingChangeReview(queryClient);
    }

    // The phone that asked gets the notice too, and its approve screen sends
    // it back home on seeing its own request.
    const reference = noticeReference(response.notification);
    if (kind === DEVICE_LINK_KIND && reference) {
      router.push(`/devices/approve/${encodeURIComponent(reference)}` as never);
      return;
    }
    if (kind === SCHEDULED_KIND && reference) {
      router.push(`/scheduled/${encodeURIComponent(reference)}` as never);
      return;
    }

    if (kind === CAMPAIGN_KIND) {
      const screen = noticeScreen(response.notification);
      router.push(((screen && CAMPAIGN_SCREENS[screen]) ?? HOME) as never);
      return;
    }

    router.push(((kind && DESTINATIONS[kind]) ?? HOME) as never);
  }, [response, queryClient]);
}

/**
 * A notice that lands while the app is open refreshes what it is about, rather
 * than waiting for the next poll: Activity and the balance together for "Money
 * in", and the payments on hold for one of those.
 */
export function useLiveNotices() {
  const queryClient = useQueryClient();

  useEffect(() => {
    const sub = Notifications.addNotificationReceivedListener(
      (notification) => {
        const kind = noticeKind(notification);
        if (kind === HELD_KIND) {
          void queryClient.invalidateQueries({ queryKey: HELD_KEY });
          return;
        }
        if (kind !== ARRIVAL_KIND) return;
        void queryClient.invalidateQueries({ queryKey: ["transfers"] });
        void queryClient.invalidateQueries({ queryKey: ["balances"] });
      }
    );
    return () => sub.remove();
  }, [queryClient]);
}

/** The Consumer's own answer about notifications, as the server holds it. */
export function useNotificationPreference() {
  const { isAuthenticated, sessionTier } = useAuth();
  const userId = useUserId();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ["notifications", "preference", userId],
    queryFn: () => apiClient.getNotificationPreference(),
    // Where notices go is not something an inbox alone gets to read or set,
    // and with no answer here registration below never runs either.
    enabled: Boolean(isAuthenticated) && sessionTier === "full",
    staleTime: 60_000,
  });

  const mutation = useMutation({
    mutationFn: (enabled: boolean) =>
      apiClient.setNotificationPreference(enabled),
    onSuccess: (enabled) => {
      queryClient.setQueryData(
        ["notifications", "preference", userId],
        enabled
      );
    },
  });

  return {
    // Undefined until the server answers. Callers must not read a default here:
    // treating "unknown" as "on" registers a token for someone who already
    // opted out, quietly opting them back in.
    enabled: query.data,
    isLoading: query.isLoading,
    setEnabled: mutation.mutate,
  };
}

/**
 * Tells the server where to reach this installation.
 *
 * Runs once the Consumer is signed in and has said they want notifications.
 * The OS prompt is only asked for at that point: permission requested before
 * anyone has expressed interest is the prompt people deny out of hand, and iOS
 * gives you exactly one chance to ask.
 *
 * A simulator has no push token to give, so it is skipped rather than treated
 * as a failure.
 */
export function usePushRegistration() {
  const { isAuthenticated } = useAuth();
  const { enabled } = useNotificationPreference();
  const ready = useReadyForPrompt();

  useEffect(() => {
    // `enabled` is undefined until the stored preference arrives. Registering
    // on the optimistic default would opt an opted-out Consumer back in on any
    // fresh install.
    if (!isAuthenticated || enabled !== true || !ready) return;
    let cancelled = false;

    void (async () => {
      // Lets Home paint first, so the system prompt arrives over the app
      // rather than over a half-drawn screen.
      await new Promise((resolve) => setTimeout(resolve, HOME_SETTLE_MS));
      if (cancelled || isOfferingInvite()) return;
      if (!Device.isDevice) return;

      // The channel has to exist before the permission prompt on Android 13+,
      // or the prompt may never appear and no token is ever issued.
      if (Platform.OS === "android") {
        await Notifications.setNotificationChannelAsync("default", {
          name: "Default",
          importance: Notifications.AndroidImportance.DEFAULT,
        });
        // Named by the server's URGENT_ANDROID_CHANNEL. Heads-up and sound,
        // because someone is waiting at a till for this one. No `sound` key:
        // Android channels already ring the system sound, and the string
        // "default" is looked up as a bundled custom sound that does not exist.
        await Notifications.setNotificationChannelAsync("payment-approval", {
          name: "Payment approvals",
          importance: Notifications.AndroidImportance.MAX,
          lockscreenVisibility:
            Notifications.AndroidNotificationVisibility.PRIVATE,
        });
      }

      const existing = await Notifications.getPermissionsAsync();
      let granted = existing.granted;
      if (!granted) {
        // Android lets an app ask twice; asking again on every return to Home
        // after a refusal would be nagging.
        if (askedThisSession) return;
        askedThisSession = true;
        granted = (
          await withSystemPrompt(() => Notifications.requestPermissionsAsync())
        ).granted;
        // Without `canAskAgain` the OS answers from the earlier refusal and
        // no prompt is shown, so there was no answer to record.
        if (existing.canAskAgain) {
          analytics.track("push_permission_answered", { granted });
        }
      }
      if (!granted || cancelled) return;

      const token = await getPushToken();
      if (!token || cancelled) return;

      await apiClient.registerPushDevice({
        token,
        platform: Platform.OS === "ios" ? "ios" : "android",
      });
    })().catch((err: unknown) => {
      // Registration is best-effort: a Consumer who cannot be reached by push
      // still has the app, the toast and the activity feed. But swallowing the
      // reason leaves "notifications just don't work" with nothing to go on,
      // so development says what happened.
      if (__DEV__) console.warn("[push] registration failed", err);
    });

    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, enabled, ready]);
}

const HOME_SETTLE_MS = 2500;
let askedThisSession = false;

/**
 * Whether the Consumer is on Home with a finished Account. Sign-up signs them
 * in before the Account is built and before the invite question, and the
 * notification prompt asked over either reads as the app wanting something
 * before it has given anything, so it waits until both are behind them.
 */
function useReadyForPrompt(): boolean {
  const pathname = usePathname();
  const { data: status } = useAccountSetupStatus();
  return pathname === "/" && status?.finished === true;
}
