import { type ReactNode, useEffect, useState } from "react";
import {
  LayoutChangeEvent,
  Platform,
  Pressable,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  Easing,
  Extrapolation,
  FadeIn,
  FadeOut,
  interpolate,
  ReduceMotion,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { runOnJS } from "react-native-worklets";
import * as Haptics from "expo-haptics";
import { router } from "expo-router";

import {
  PRESS_IN_MS,
  PRESS_OUT_MS,
  PRESSED_SCALE,
} from "@/components/ui/atoms/HapticPressable";
import {
  HeldBannerControls,
  HeldBannerFace,
  heldWords,
} from "@/components/held/HeldBanner";
import { HeldPaymentSheet } from "@/components/held/HeldPaymentSheet";
import { tokenAmount, useSymbolOf } from "@/components/scheduled/ScheduleParts";
import { useOnPhoto } from "@/components/ui/glass";
import {
  STATUS_CARD_HEIGHT,
  StatusCardFace,
  type StatusCardProps,
  Wash,
} from "@/components/ui/organisms/home/StatusCard";
import { useAuth } from "@/contexts/AuthContext";
import { useAccount } from "@/hooks/useAccount";
import { useAwaitingPayments } from "@/hooks/useAwaitingPayments";
import { useCountdown } from "@/hooks/useCountdown";
import { useHeldPayments } from "@/hooks/useHeldPayments";
import { useDeviceNeedsRestore } from "@/hooks/useDeviceNeedsRestore";
import { useLinkRequests } from "@/hooks/usePhones";
import { usePendingAccountChange } from "@/hooks/usePendingAccountChange";
import { useInitiatedChanges } from "@/hooks/useInitiatedChange";
import { usePendingChangeAcknowledgement } from "@/hooks/usePendingChangeAcknowledgement";
import { usePasskeyLogin } from "@/hooks/usePasskeyLogin";
import { cn } from "@/utils/cn";
import { requestApproval } from "@/utils/approvalRequests";
import { isStuck, type HeldPayment } from "@/utils/heldPayments";

export type StatusItem = StatusCardProps & { key: string };

/** How far a banner's words travel before they are gone, as a share of the card's width. */
const DRIFT = 0.1;
/**
 * Apple's settle for something a finger lets go of: critically damped, 0.4s
 * response. It still runs under Reduce Motion, where the drift is dropped and
 * only the crossfade is left, which is the reduced form of this motion.
 */
const RESPONSE = 0.4;
const SPRING_FREQUENCY = (2 * Math.PI) / RESPONSE;
const SETTLE = {
  mass: 1,
  stiffness: SPRING_FREQUENCY ** 2,
  damping: 2 * SPRING_FREQUENCY,
  reduceMotion: ReduceMotion.Never,
};
/** Seconds a release carries on for at UIScrollView's normal deceleration (0.998). */
const PROJECTION = 0.998 / (1 - 0.998) / 1000;
const RUBBER_BAND = 0.55;
/** How long banners take to change places when one arrives or leaves. */
const CHANGE_MS = 320;
/**
 * How long a finger rests on the card before it shows as pressed: the wait
 * UIScrollView makes before handing a touch to what is under it, so the start
 * of a swipe never looks like a press.
 */
const PRESS_DELAY_MS = 150;
/**
 * How far off its page a card can be and still read as settled: at 0.02 its
 * words are at 96% and about a point from rest. A touch on a card further out
 * than this catches it instead of opening it.
 */
const STILL = 0.02;
const PRESS_EASING = Easing.out(Easing.quad);
/**
 * TalkBack's double tap arrives as "activate" once it is listed, instead of as
 * a click on the pressable. iOS would list it as an extra rotor item, so there
 * VoiceOver goes through onAccessibilityTap.
 */
const OPEN_ACTIONS =
  Platform.OS === "android" ? [{ name: "activate" as const }] : undefined;

const NO_ITEMS: StatusItem[] = [];

interface StatusCarouselProps {
  /**
   * Security notices from the server. They go ahead of every other page,
   * because people rarely swipe past the first.
   */
  urgent?: StatusItem[];
  /** The page for an Account known to hold nothing, or null. */
  empty: StatusItem | null;
  /** Offers for what the Consumer has not tried, shown after anything that needs them. */
  nudges: StatusItem[];
  style?: StyleProp<ViewStyle>;
}

/**
 * Home's status slot, one page at a time: a security notice if one is running,
 * then whatever needs the Consumer, then the empty state, then nudges. Nothing here can be dismissed; each page
 * goes when what it describes stops being true.
 *
 * A carousel rather than a single slot because these arrive independently: a
 * staged settings change is not a reason to stop offering Earn, and Earn is not
 * a reason to bury the change. People rarely swipe past the first page, which
 * is why anything that needs them comes first.
 *
 * A change the Consumer started themselves lands here and nowhere else. It is
 * not an emergency, so it does not interrupt, but it is the only place they can
 * see the wait running down and still call it off, so it must not be silent
 * either.
 */
/** Opened once per launch, so Later on that screen sticks until next time. */
let linkPhoneShown = false;

export function StatusCarousel({
  urgent = NO_ITEMS,
  empty,
  nudges,
  style,
}: StatusCarouselProps) {
  const onPhoto = useOnPhoto();
  const { sessionTier, user } = useAuth();
  const { data: account } = useAccount();
  const { data: change } = usePendingAccountChange();
  const { data: restore } = useDeviceNeedsRestore();
  const { data: linkRequests } = useLinkRequests();

  // A phone the Account does not know yet, with another phone to ask, opens
  // straight onto the request: it is the one thing this phone can't do.
  useEffect(() => {
    if (!restore?.canAskAnotherPhone || linkPhoneShown) return;
    linkPhoneShown = true;
    router.push("/link-phone" as never);
  }, [restore?.canAskAnotherPhone]);
  const { data: awaiting } = useAwaitingPayments();
  const { data: held } = useHeldPayments();
  const [openHeld, setOpenHeld] = useState<HeldPayment | null>(null);
  const [heldVisible, setHeldVisible] = useState(false);
  const symbolOf = useSymbolOf();
  const { reopen, requestReview } = usePendingChangeAcknowledgement();
  const { startedHere } = useInitiatedChanges();
  const passkey = usePasskeyLogin();
  const [passkeyHint, setPasskeyHint] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [width, setWidth] = useState(0);
  const position = useSharedValue(0);
  const dragFrom = useSharedValue(0);
  const grabX = useSharedValue(0);
  // Whether the touch now on the card became a swipe, or caught a card still
  // moving. Either way, lifting the finger opens nothing.
  const swiped = useSharedValue(false);
  const caught = useSharedValue(false);
  const pressed = useSharedValue(0);
  const reduceMotion = useReducedMotion();
  const remaining = useCountdown(change?.executableAt ?? null);

  const banners: StatusItem[] = [...urgent];

  // Before everything, including a waiting Payment: nothing else on the
  // screen can be finished until this is. An email code opened this session,
  // so it can look and nothing more, and the passkey is the one thing that
  // changes that. Signing in with it replaces the session in place and this
  // card goes with it.
  if (sessionTier === "entry") {
    const upgrade = async () => {
      if (passkey.busy) return;
      setPasskeyHint(null);
      const outcome = await passkey.signIn(user?.id);
      if (outcome === "wrong-account") {
        const opened = passkey.wrongAccountEmail();
        setPasskeyHint(
          opened
            ? `That passkey opens ${opened}`
            : "That passkey opens another account"
        );
      } else if (outcome === "no-account") {
        setPasskeyHint("That passkey is not on any account");
      } else if (outcome === "no-passkey") {
        setPasskeyHint("No passkey on this phone");
      } else if (outcome === "failed") {
        setPasskeyHint("That did not work. Tap to retry");
      }
    };
    banners.push({
      key: "entry-session",
      art: "passkey",
      title: "Looking, not spending",
      subtitle: passkey.busy
        ? "Waiting for your passkey"
        : (passkeyHint ?? "Sign in with your passkey to send"),
      onPress: () => void upgrade(),
    });
  }

  // A send the Consumer can still stop, for minutes at most. Nothing else here
  // runs out that fast.
  const heldPayments = held ?? [];
  for (const payment of heldPayments) {
    const amount = tokenAmount(
      payment.amountRaw,
      payment.mint,
      payment.decimals,
      symbolOf(payment.mint)
    );
    banners.push({
      key: `held-${payment.id}`,
      art: "held",
      title: amount,
      subtitle: `${heldWords(payment)} ${payment.recipientLabel}`,
      custom: {
        face: <HeldBannerFace payment={payment} />,
        controls: isStuck(payment)
          ? undefined
          : (ignorePress) => (
              <HeldBannerControls payment={payment} ignorePress={ignorePress} />
            ),
      },
      onPress: () => {
        setOpenHeld(payment);
        setHeldVisible(true);
      },
    });
  }
  // The newest one, so a payment just made is the banner showing.
  const newestHeld = heldPayments.reduce<string | null>(
    (newest, { id, createdAt }) =>
      newest && newest >= `${createdAt} ${id}` ? newest : `${createdAt} ${id}`,
    null
  );
  const newestHeldPage = banners.findIndex(
    ({ key }) => newestHeld && key === `held-${newestHeld.split(" ")[1]}`
  );

  // Whose change it is, decided by this device. A phone that did not start it
  // is either the Consumer's other phone or somebody else's, and both want the
  // wording that treats it as something to refuse.
  const mine = change ? startedHere(change.transactionIndex) : false;
  // A rotation is a pending change like any other, so it gets one banner
  // rather than two: the wording is the only thing that differs.
  const restoring = !!account?.pendingApprovalSigner;

  // First, and above everything else here. Somebody with a Payment waiting was
  // told to open the app by a checkout they are still standing at, so it has to
  // be the thing they see, not a card they have to swipe to.
  const waiting = awaiting ?? [];
  if (waiting.length > 0) {
    banners.push({
      key: "finish-payment",
      art: "payment",
      title:
        waiting.length === 1
          ? "Finish your payment"
          : `${waiting.length} payments need you`,
      subtitle:
        waiting.length === 1
          ? `${waiting[0].merchantDisplayName} is waiting`
          : "Tap to finish them",
      onPress: () =>
        waiting.length === 1
          ? requestApproval(waiting[0].reference)
          : router.push("/finish-payment"),
    });
  }

  // Somebody is holding a new phone and waiting on this one. Short-lived, so
  // right after a waiting Payment.
  const linkRequest = linkRequests?.[0];
  if (linkRequest) {
    banners.push({
      key: "link-request",
      art: "phone",
      title: `Approve ${linkRequest.deviceName}?`,
      subtitle: "It wants to use your Account",
      onPress: () =>
        router.push(
          `/devices/approve/${encodeURIComponent(linkRequest.id)}` as never
        ),
    });
  }

  if (change && restoring) {
    banners.push({
      key: "pending-change",
      art: "phone",
      title: mine ? "Recovering this phone" : "A phone is being added",
      subtitle: remaining
        ? `Takes over in ${remaining}`
        : "Waiting on approval",
      // Review means the same thing either way here: the screen that shows the
      // wait running down and still offers to call it off. Asked for, so it
      // opens even on the phone that started the change.
      onPress: requestReview,
    });
  } else if (change) {
    banners.push({
      key: "pending-change",
      art: "clock",
      title: mine ? ownChangeTitle(change.kind) : "Account change pending",
      subtitle: remaining
        ? `Goes through in ${remaining}`
        : mine
          ? "Needs your approval"
          : "Waiting for a second approval",
      // Their own change opens the review they asked for, which shows the wait
      // and offers to cancel it, as the success screen promised. Somebody
      // else's is a thing to refuse, and the only screen that offers that is
      // the notice they dismissed to get here, so tapping puts it back.
      onPress: mine ? requestReview : reopen,
    });
  } else if (restore?.needsRestore) {
    // Ahead of everything except a Payment somebody is waiting to finish: until
    // this is done the Account can be looked at and not spent from, and nothing
    // else on the screen explains why.
    // Holding the other phone is the common case, and asking it takes a tap.
    // Recovery, a day long, is for when there is no other phone to ask.
    banners.push({
      key: "device-restore",
      art: "phone",
      title: restore.canAskAnotherPhone
        ? "Approve this phone"
        : "Set up this phone to send",
      subtitle: restore.canAskAnotherPhone
        ? "Tap Approve on your other phone"
        : "Recover your Account on this phone",
      onPress: () =>
        router.push(
          (restore.canAskAnotherPhone
            ? "/link-phone"
            : "/settings/restore-device") as never
        ),
    });
  }

  if (empty) banners.push(empty);
  banners.push(...nudges);

  const last = Math.max(banners.length - 1, 0);

  // Back onto the last banner when the one showing goes.
  useEffect(() => {
    if (position.value > last) position.value = withSpring(last, SETTLE);
  }, [last, position]);

  // The banner showing stays put when one before it arrives or leaves.
  const keys = banners.map(({ key }) => key);
  useAnimatedReaction(
    () => keys,
    (next, previous) => {
      if (!previous) return;
      const at = Math.round(position.value);
      const moved = next.indexOf(previous[at]);
      if (moved >= 0 && moved !== at)
        position.value = withTiming(moved, {
          duration: CHANGE_MS,
          easing: Easing.out(Easing.cubic),
          reduceMotion: ReduceMotion.Never,
        });
    },
    [keys.join()]
  );

  useAnimatedReaction(
    () => newestHeld,
    (newest, previous) => {
      if (newest && newest !== previous && !(previous && previous > newest))
        position.value = withSpring(newestHeldPage, SETTLE);
    },
    [newestHeld, newestHeldPage]
  );

  useAnimatedReaction(
    () => Math.min(Math.max(Math.round(position.value), 0), last),
    (next, previous) => {
      if (next !== previous) runOnJS(setPage)(next);
    },
    [last]
  );

  const swipeable = banners.length > 1 && width > 0;
  const swipe = Gesture.Pan()
    .enabled(swipeable)
    .activeOffsetX([-10, 10])
    .failOffsetY([-10, 10])
    // A banner still settling stops under the finger, so it can be caught.
    .onBegin(() => {
      swiped.value = false;
      caught.value =
        Math.abs(position.value - Math.round(position.value)) > STILL;
      cancelAnimation(position);
    })
    .onStart((event) => {
      // The press it might have been lets go as soon as it is a swipe, without
      // waiting on React Native to cancel the pressable: on a device that
      // cancel does not always arrive, and the release would open the banner.
      swiped.value = true;
      pressed.value = withTiming(0, {
        duration: PRESS_OUT_MS,
        easing: PRESS_EASING,
      });
      const at = position.value;
      dragFrom.value =
        at < 0 ? unband(at) : at > last ? last + unband(at - last) : at;
      // Track from where the pan took over, not where the finger first landed,
      // so the card does not jump by the distance it took to recognise it.
      grabX.value = event.translationX;
    })
    .onUpdate((event) => {
      const raw = dragFrom.value - (event.translationX - grabX.value) / width;
      position.value =
        raw < 0 ? band(raw) : raw > last ? last + band(raw - last) : raw;
    })
    .onFinalize((event, success) => {
      const at = position.value;
      if (!success) {
        // A tap or a vertical scroll only lands the banner where it is.
        position.value = withSpring(
          Math.min(Math.max(Math.round(at), 0), last),
          SETTLE
        );
        return;
      }
      const from = Math.min(Math.max(Math.round(dragFrom.value), 0), last);
      const release = -event.velocityX / width;
      const target = Math.min(
        Math.max(Math.round(at + release * PROJECTION), from - 1, 0),
        from + 1,
        last
      );
      // The release speed carries into the settle, capped where a critically
      // damped spring would start to overshoot and flash the banner beyond.
      const reach = SPRING_FREQUENCY * Math.abs(target - at);
      position.value = withSpring(target, {
        ...SETTLE,
        velocity: Math.min(Math.max(release, -reach), reach),
      });
    });

  const turnTo = (target: number) => {
    const next = Math.min(Math.max(target, 0), last);
    setPage(next);
    position.value = withSpring(next, SETTLE);
  };

  const pressStyle = useAnimatedStyle(() => ({
    transform: [
      {
        scale: reduceMotion ? 1 : 1 - (1 - PRESSED_SCALE) * pressed.value,
      },
    ],
  }));

  const heldSheet = (
    <HeldPaymentSheet
      payment={heldPayments.find(({ id }) => id === openHeld?.id) ?? openHeld}
      visible={
        heldVisible && heldPayments.some(({ id }) => id === openHeld?.id)
      }
      onClose={() => setHeldVisible(false)}
    />
  );

  if (banners.length === 0) return heldSheet;
  // A page can disappear while it is showing, such as a payment just finished.
  const current = Math.min(page, last);
  const showing = banners[current];
  const drift = reduceMotion ? 0 : DRIFT * width;
  const notAPress = () => swipeable && (swiped.value || caught.value);

  const pressIn = () => {
    if (notAPress() || !showing.onPress) return;
    pressed.value = withTiming(1, {
      duration: PRESS_IN_MS,
      easing: PRESS_EASING,
    });
  };
  const pressOut = () => {
    pressed.value = withTiming(0, {
      duration: PRESS_OUT_MS,
      easing: PRESS_EASING,
    });
  };
  // The tick waits for the press itself, not the touch: a touch here may be
  // the start of a swipe, and a swipe should not feel like a tap.
  const press = () => {
    if (notAPress() || !showing.onPress) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    showing.onPress();
  };

  return (
    <Animated.View
      entering={FadeIn.duration(CHANGE_MS)}
      exiting={FadeOut.duration(CHANGE_MS)}
      style={style}
    >
      {heldSheet}
      {/* One card for every banner. Their washes blend with the finger; the
          words and art belong to whichever banner the card is closer to, so
          two sets never show at once, however long a swipe is held. */}
      <GestureDetector gesture={swipe}>
        <View
          onLayout={(event: LayoutChangeEvent) =>
            setWidth(event.nativeEvent.layout.width)
          }
        >
          <Animated.View style={pressStyle}>
            <Pressable
              accessibilityRole={showing.onPress ? "button" : undefined}
              accessibilityLabel={`${showing.title}. ${showing.subtitle}`}
              // A screen reader's double tap opens the banner directly, so it
              // never depends on whether the last finger on the card swiped.
              onAccessibilityTap={showing.onPress}
              accessibilityActions={OPEN_ACTIONS}
              onAccessibilityAction={({ nativeEvent }) => {
                if (nativeEvent.actionName === "activate") showing.onPress?.();
              }}
              unstable_pressDelay={PRESS_DELAY_MS}
              onPressIn={pressIn}
              onPressOut={pressOut}
              onPress={press}
              className="overflow-hidden rounded-[24px]"
              style={{ height: STATUS_CARD_HEIGHT }}
            >
              {banners.map(({ key, art }, index) => (
                <WashLayer
                  key={key}
                  index={index}
                  last={last}
                  position={position}
                >
                  <Wash scene={art} />
                </WashLayer>
              ))}
              {banners.map(({ key, onPress: _, custom, ...face }, index) => (
                <FaceLayer
                  key={key}
                  index={index}
                  last={last}
                  position={position}
                  drift={drift}
                >
                  {custom?.face ?? <StatusCardFace {...face} />}
                </FaceLayer>
              ))}
            </Pressable>
            {/* Beside the card's own press rather than inside it, so a screen
                reader reaches the controls. */}
            {banners.map(({ key, custom }, index) =>
              custom?.controls ? (
                <FaceLayer
                  key={key}
                  index={index}
                  last={last}
                  position={position}
                  drift={drift}
                  touchable={index === current}
                >
                  <View
                    pointerEvents="box-none"
                    className="flex-1 flex-row items-center justify-end pr-4"
                  >
                    {custom.controls(notAPress)}
                  </View>
                </FaceLayer>
              ) : null
            )}
          </Animated.View>
        </View>
      </GestureDetector>

      {/* A screen reader cannot make the pan, so the dots page the way a
          UIPageControl does: swipe up or down on them. */}
      {banners.length > 1 && (
        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Banners"
          accessibilityValue={{
            text: `${showing.title}, ${current + 1} of ${banners.length}`,
          }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={({ nativeEvent }) =>
            turnTo(current + (nativeEvent.actionName === "increment" ? 1 : -1))
          }
          className="mt-[18px] flex-row items-center justify-center gap-[6px]"
        >
          {banners.map((banner, index) => (
            <PageDot
              key={banner.key}
              index={index}
              position={position}
              onPhoto={onPhoto}
            />
          ))}
        </View>
      )}
    </Animated.View>
  );
}

/** Apple's rubber band, in banners: the further past an end, the less it follows. */
function band(overshoot: number) {
  "worklet";
  return (overshoot * RUBBER_BAND) / (1 + RUBBER_BAND * Math.abs(overshoot));
}

/** The drag that would have banded this far, so a caught bounce does not jump. */
function unband(banded: number) {
  "worklet";
  return banded / (RUBBER_BAND * (1 - Math.abs(banded)));
}

/**
 * A banner's place in the row. It slides over when one before it arrives or
 * leaves, so the banners change places the way they do under a finger.
 */
function usePlace(index: number) {
  return useDerivedValue(
    () =>
      withTiming(index, {
        duration: CHANGE_MS,
        easing: Easing.out(Easing.cubic),
        reduceMotion: ReduceMotion.Never,
      }),
    [index]
  );
}

interface LayerProps {
  index: number;
  last: number;
  position: SharedValue<number>;
  children: ReactNode;
}

/**
 * Each wash lies over the one before it: the lower of the two in play stays
 * solid and the upper fades across it, so the card never thins to the page.
 * Animated styles stay apart from any className: see HapticPressable.
 */
function WashLayer({ index, last, position, children }: LayerProps) {
  const place = usePlace(index);
  const layer = useAnimatedStyle(() => {
    const above = place.value - Math.min(Math.max(position.value, 0), last);
    return { opacity: above <= -1 ? 0 : Math.min(Math.max(1 - above, 0), 1) };
  });
  return (
    <Animated.View
      pointerEvents="none"
      entering={FadeIn.duration(CHANGE_MS)}
      exiting={FadeOut.duration(CHANGE_MS)}
      style={StyleSheet.absoluteFill}
    >
      <Animated.View style={[StyleSheet.absoluteFill, layer]}>
        {children}
      </Animated.View>
    </Animated.View>
  );
}

/**
 * Words and art are gone by halfway and the next banner's start from there,
 * so only one set is ever readable. Past either end they drift without
 * fading, since nothing is coming.
 */
function FaceLayer({
  index,
  last,
  position,
  drift,
  touchable = false,
  children,
}: LayerProps & { drift: number; touchable?: boolean }) {
  const place = usePlace(index);
  const layer = useAnimatedStyle(() => {
    const away = Math.min(Math.max(position.value, 0), last) - place.value;
    return {
      opacity: interpolate(
        Math.abs(away),
        [0, 0.5],
        [1, 0],
        Extrapolation.CLAMP
      ),
      transform: [
        {
          translateX: interpolate(
            position.value - place.value,
            [-0.5, 0, 0.5],
            [drift, 0, -drift],
            Extrapolation.CLAMP
          ),
        },
      ],
    };
  });
  const reach = touchable ? "box-none" : "none";
  return (
    <Animated.View
      pointerEvents={reach}
      entering={FadeIn.duration(CHANGE_MS)}
      exiting={FadeOut.duration(CHANGE_MS)}
      style={StyleSheet.absoluteFill}
    >
      <Animated.View
        pointerEvents={reach}
        style={[StyleSheet.absoluteFill, layer]}
      >
        {children}
      </Animated.View>
    </Animated.View>
  );
}

/**
 * An unlit dot's alpha as a share of a lit one's (white/30 of white/80,
 * foreground/10 of foreground/45), so fading a dot lands on the resting color.
 */
const DOT_REST = { onPhoto: 30 / 80, plain: 10 / 45 };

function PageDot({
  index,
  position,
  onPhoto,
}: {
  index: number;
  position: SharedValue<number>;
  onPhoto: boolean;
}) {
  const rest = onPhoto ? DOT_REST.onPhoto : DOT_REST.plain;
  const lit = useAnimatedStyle(() => ({
    opacity: interpolate(
      Math.abs(position.value - index),
      [0, 1],
      [1, rest],
      Extrapolation.CLAMP
    ),
  }));
  return (
    <Animated.View style={lit}>
      <View
        className={cn(
          "size-[6px] rounded-full",
          onPhoto ? "bg-white/80" : "bg-foreground/45"
        )}
      />
    </Animated.View>
  );
}

/** Names the change by what it does, so the banner matches the page it is about. */
function ownChangeTitle(kind: string | null): string {
  switch (kind) {
    case "spending_limit":
      return "Quick pay change on its way";
    case "passkey":
      return "Passkey change on its way";
    case "recovery_key":
      return "Key change on its way";
    default:
      return "Change on its way";
  }
}
