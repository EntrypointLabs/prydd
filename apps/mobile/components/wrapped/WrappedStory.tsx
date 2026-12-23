import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  useWindowDimensions,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import * as Haptics from "expo-haptics";
import { StatusBar } from "expo-status-bar";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  Easing,
  FadeIn,
  interpolate,
  ReduceMotion,
  type SharedValue,
  SlideInDown,
  SlideInUp,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { runOnJS } from "react-native-worklets";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { IconSymbol } from "@/components/ui/atoms/IconSymbol";
import { Typography } from "@/components/ui/atoms/Typography";
import { EASE_OUT } from "@/components/ui/motion/tokens";
import { Enter } from "@/components/wrapped/motion";
import { PryddMark } from "@/components/wrapped/PryddMark";
import { Snow } from "@/components/wrapped/Snow";
import {
  WrappedBackdrop,
  WrappedShareCard,
  WrappedSlideView,
} from "@/components/wrapped/WrappedSlides";
import { WORLDS } from "@/components/wrapped/worlds";
import { analytics } from "@/utils/analytics";
import {
  wrappedPersona,
  wrappedSlides,
  type WrappedSlide,
  type WrappedStats,
  type WrappedWorldKey,
} from "@/utils/wrapped";

/** Long enough to read a page twice, short enough that nobody waits. */
const PAGE_MS = 6500;
const HOLD_MS = 180;
/** How far a downward drag travels before letting go closes the story. */
const CLOSE_DRAG = 110;

const WIPE_MS = 460;

/** Each page's colour. No two that can follow each other share one. */
const PAGE_WORLD: Record<
  Exclude<WrappedSlide["id"], "persona">,
  WrappedWorldKey
> = {
  intro: "night",
  joined: "butter",
  moves: "teal",
  moved: "peach",
  rhythm: "lavender",
  received: "sand",
  people: "rose",
  bank: "periwinkle",
  merchant: "butter",
  token: "slate",
  earn: "sage",
  summary: "paper",
};

/** A persona brings its own colour, and a second one for when the page before wears the first. */
function worldKeyOf(slides: WrappedSlide[], index: number): WrappedWorldKey {
  const slide = slides[index];
  if (slide.kind !== "persona") return PAGE_WORLD[slide.id];
  const before = slides[index - 1];
  const taken =
    before && before.kind !== "persona" ? PAGE_WORLD[before.id] : null;
  return taken === slide.persona.world
    ? slide.persona.alt
    : slide.persona.world;
}

function Segment({
  place,
  index,
  progress,
  color,
}: {
  place: number;
  index: number;
  progress: SharedValue<number>;
  color: string;
}) {
  const fill = useAnimatedStyle(() => ({
    width: `${(place < index ? 1 : place > index ? 0 : progress.get()) * 100}%`,
  }));
  return (
    <View className="h-[3px] flex-1 overflow-hidden rounded-full">
      <View
        className="absolute inset-0 opacity-25"
        // DYNAMIC-COLOR (colour set by the caller)
        style={{ backgroundColor: color }}
      />
      <Animated.View
        className="h-full rounded-full"
        // REANIMATED-EXCEPTION + DYNAMIC-COLOR (animated width; colour set by the caller)
        style={[{ backgroundColor: color }, fill]}
      />
    </View>
  );
}

export function WrappedStory({
  stats,
  onClose,
}: {
  stats: WrappedStats;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const slides = useMemo(() => wrappedSlides(stats), [stats]);
  const persona = useMemo(() => wrappedPersona(stats), [stats]);
  const [index, setIndex] = useState(0);
  const [sharing, setSharing] = useState(false);
  const { width } = useWindowDimensions();
  const card = useRef<View>(null);

  const [turn, setTurn] = useState({ from: WORLDS.night.bg, back: false });

  const slide = slides[index];
  const world = WORLDS[worldKeyOf(slides, index)];
  const personaWorld =
    WORLDS[
      worldKeyOf(
        slides,
        slides.findIndex((each) => each.kind === "persona")
      )
    ];
  const last = index === slides.length - 1;

  const progress = useSharedValue(0);
  const held = useSharedValue(0);
  const drag = useSharedValue(0);

  const go = (to: number) => {
    if (to < 0 || to >= slides.length || to === index) return;
    void Haptics.selectionAsync();
    const next = slides[to];
    if (next.kind === "persona") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
    setTurn({ from: world.bg, back: to < index });
    setIndex(to);
  };
  const advance = () => go(index + 1);

  // The page's clock. It belongs to the page on screen, so it restarts with it.
  useEffect(() => {
    cancelAnimation(progress);
    if (last) {
      progress.set(1);
      return;
    }
    progress.set(0);
    progress.set(
      withTiming(
        1,
        // A timer, not decoration: with Reduce Motion on it would otherwise
        // finish at once and run the story straight through to its last page.
        {
          duration: PAGE_MS,
          easing: Easing.linear,
          reduceMotion: ReduceMotion.Never,
        },
        (finished) => {
          if (finished) runOnJS(advance)();
        }
      )
    );
    return () => cancelAnimation(progress);
    // `advance` is rebuilt every render and reads the page it was built for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, last, progress]);

  // Kept apart from `held`, which is still on its way to 1 when a pause is
  // undone at once, as a share that fails before it starts does.
  const paused = useRef(false);
  const pause = () => {
    if (last) return;
    paused.current = true;
    cancelAnimation(progress);
    held.set(withTiming(1, { duration: 160 }));
  };
  const resume = () => {
    if (!paused.current) return;
    paused.current = false;
    held.set(withTiming(0, { duration: 160 }));
    if (last) return;
    progress.set(
      withTiming(
        1,
        {
          duration: PAGE_MS * (1 - progress.get()),
          easing: Easing.linear,
          reduceMotion: ReduceMotion.Never,
        },
        (finished) => {
          if (finished) runOnJS(advance)();
        }
      )
    );
  };

  const close = () => {
    analytics.track("wrapped_closed", { page: slide.id, finished: last });
    onClose();
  };

  const pan = Gesture.Pan()
    .activeOffsetY(14)
    .failOffsetX([-24, 24])
    .onUpdate((event) => {
      drag.set(Math.max(0, event.translationY));
    })
    .onEnd((event) => {
      if (drag.get() > CLOSE_DRAG || event.velocityY > 900) {
        runOnJS(close)();
        return;
      }
      drag.set(withTiming(0, { duration: 260, easing: EASE_OUT }));
    });

  const page = useAnimatedStyle(() => ({
    borderRadius: interpolate(drag.get(), [0, CLOSE_DRAG], [0, 36], "clamp"),
    transform: [
      { translateY: drag.get() * 0.9 },
      { scale: interpolate(drag.get(), [0, 400], [1, 0.88], "clamp") },
    ],
  }));
  // Holding a page clears everything that is not the page.
  const chrome = useAnimatedStyle(() => ({ opacity: 1 - held.get() }));

  const share = async () => {
    setSharing(true);
    pause();
    try {
      // Loaded on tap: a binary built before these native modules existed
      // must still open the story and fail here instead of at import.
      /* eslint-disable @typescript-eslint/no-require-imports */
      const { captureRef } =
        require("react-native-view-shot") as typeof import("react-native-view-shot");
      const Sharing = require("expo-sharing") as typeof import("expo-sharing");
      /* eslint-enable @typescript-eslint/no-require-imports */
      const uri = await captureRef(card, {
        format: "png",
        quality: 1,
        fileName: `prydd-wrapped-${stats.year}`,
      });
      analytics.track("wrapped_shared", { persona: persona.key });
      await Sharing.shareAsync(uri, {
        mimeType: "image/png",
        UTI: "public.png",
      });
    } catch {
      Alert.alert("Could not share your Wrapped", "Please try again.");
    } finally {
      setSharing(false);
      resume();
    }
  };

  return (
    <View className="flex-1 bg-black">
      <StatusBar style={world.dark ? "light" : "dark"} animated />
      {last ? null : (
        // The card every page shares, laid out off screen so it can be
        // pictured before the last page has drawn it.
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          collapsable={false}
          className="absolute left-[-10000px] top-0 px-6"
          // MEASURED-LAYOUT (the card is as wide as it is on the last page)
          style={{ width }}
        >
          <WrappedShareCard
            ref={card}
            stats={stats}
            persona={persona}
            world={personaWorld}
          />
        </View>
      )}
      <GestureDetector gesture={pan}>
        <Animated.View
          // REANIMATED-EXCEPTION + DYNAMIC-COLOR (follows the drag to close; the colour is held in state)
          style={[
            // The colour of the page just left, for the next one to wipe over.
            { flex: 1, overflow: "hidden", backgroundColor: turn.from },
            page,
          ]}
        >
          <Animated.View
            key={slide.id}
            pointerEvents="none"
            className="absolute inset-0"
            entering={
              reduceMotion
                ? FadeIn.duration(200)
                : (turn.back ? SlideInUp : SlideInDown)
                    .duration(WIPE_MS)
                    .easing(EASE_OUT)
            }
          >
            <WrappedBackdrop world={world} />
            {/* Flecks on a bright page read as dust, so it only snows at night. */}
            {world === WORLDS.night && <Snow color={world.ink} />}
          </Animated.View>

          {/* Tap the left third to go back and the rest to go on; hold either
              to stop the clock. */}
          <View className="absolute inset-0 flex-row">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Previous page"
              className="w-[30%]"
              delayLongPress={HOLD_MS}
              onLongPress={pause}
              onPressOut={resume}
              onPress={() => go(index - 1)}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Next page"
              className="flex-1"
              delayLongPress={HOLD_MS}
              onLongPress={pause}
              onPressOut={resume}
              onPress={advance}
            />
          </View>

          <View
            pointerEvents="box-none"
            className="flex-1"
            // MEASURED-LAYOUT (safe-area insets)
            style={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom }}
          >
            <Animated.View style={chrome} pointerEvents="box-none">
              <View
                className="flex-row gap-1 px-4"
                accessibilityRole="progressbar"
                accessibilityLabel={`Page ${index + 1} of ${slides.length}`}
              >
                {slides.map((each, place) => (
                  <Segment
                    key={each.id}
                    place={place}
                    index={index}
                    progress={progress}
                    color={world.ink}
                  />
                ))}
              </View>
              <View
                pointerEvents="box-none"
                className="flex-row items-center justify-between pl-5 pr-2 pt-2"
              >
                <View
                  pointerEvents="none"
                  className="flex-row items-center gap-2"
                >
                  <PryddMark size={16} color={world.ink} />
                  <Typography
                    weight="600"
                    className="text-[13px] leading-[18px]"
                    // DYNAMIC-COLOR (the page's own ink)
                    style={{ color: world.ink }}
                  >
                    {`Wrapped ${stats.year}`}
                  </Typography>
                </View>
                <View className="flex-row items-center">
                  {last ? null : (
                    <HapticPressable
                      accessibilityRole="button"
                      accessibilityLabel="Share your Wrapped"
                      accessibilityState={{ busy: sharing }}
                      disabled={sharing}
                      onPress={share}
                      hitSlop={6}
                      className="size-11 items-center justify-center"
                    >
                      <IconSymbol
                        name="square.and.arrow.up"
                        size={21}
                        weight="medium"
                        color={world.ink}
                      />
                    </HapticPressable>
                  )}
                  <HapticPressable
                    accessibilityRole="button"
                    accessibilityLabel="Close"
                    onPress={close}
                    hitSlop={6}
                    className="size-11 items-center justify-center"
                  >
                    <Ionicons name="close" size={26} color={world.ink} />
                  </HapticPressable>
                </View>
              </View>
            </Animated.View>

            <Animated.View
              key={slide.id}
              entering={reduceMotion ? FadeIn.duration(200) : undefined}
              pointerEvents="box-none"
              className="flex-1"
            >
              {slide.kind === "summary" ? (
                <View
                  pointerEvents="box-none"
                  className="flex-1 justify-center px-6"
                >
                  <View pointerEvents="none">
                    <Enter step={0} from="small">
                      <WrappedShareCard
                        ref={card}
                        stats={stats}
                        persona={persona}
                        world={personaWorld}
                      />
                    </Enter>
                  </View>
                  <Enter step={4}>
                    <View className="mt-6 flex-row gap-3">
                      <HapticPressable
                        accessibilityRole="button"
                        onPress={close}
                        className="h-14 flex-1 items-center justify-center rounded-full bg-black/[0.06]"
                      >
                        <Typography
                          weight="600"
                          className="text-[15px] text-[#0E0F0C]"
                        >
                          Done
                        </Typography>
                      </HapticPressable>
                      <HapticPressable
                        accessibilityRole="button"
                        accessibilityState={{ busy: sharing }}
                        disabled={sharing}
                        onPress={share}
                        className="h-14 flex-[1.4] flex-row items-center justify-center gap-2 rounded-full bg-black"
                      >
                        {sharing ? (
                          <ActivityIndicator size="small" color="#FFFFFF" />
                        ) : (
                          <IconSymbol
                            name="square.and.arrow.up"
                            size={18}
                            weight="semibold"
                            color="#FFFFFF"
                          />
                        )}
                        <Typography
                          weight="600"
                          className="text-[15px] text-white"
                        >
                          Share
                        </Typography>
                      </HapticPressable>
                    </View>
                  </Enter>
                </View>
              ) : (
                <View pointerEvents="none" className="flex-1">
                  <WrappedSlideView slide={slide} world={world} stats={stats} />
                </View>
              )}
            </Animated.View>
          </View>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}
