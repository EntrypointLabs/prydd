import React, { useEffect } from "react";
import { View } from "react-native";
import { Image } from "expo-image";
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import Svg, {
  Defs,
  Line,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";

import { Typography } from "@/components/ui/atoms/Typography";
import {
  formatMemberMonth,
  formatUsd,
  plusProgress,
  type PlusStatus,
} from "@/utils/plus";

const LOCKUP = require("@/assets/images/logo/prydd-lockup-black.png");
const MARK = require("@/assets/images/logo/prydd-mark-black-2048.png");
const LOCKUP_RATIO = 1407 / 241;

export const PLUS_CARD_RATIO = 1.586;
const INK = "#17171A";
/** Below this a card carries no words, only the mark and the plus. */
const SMALL = 140;
const EASE_OUT = Easing.bezier(0.22, 1, 0.36, 1);
const MOVE_MS = { none: 0, rise: 700, flip: 900 } as const;
/** Animated views take no className here: see HapticPressable. */
const FILL = {
  position: "absolute",
  height: 2,
  borderRadius: 1,
  backgroundColor: INK,
} as const;

type PlusCardEntrance = keyof typeof MOVE_MS;

/**
 * Prydd Plus as a thing you hold: a brushed silver card. Every Plus surface
 * shows this one object, at whatever size it has room for. The big card also
 * carries the Consumer's standing, so no page has to say it twice.
 */
export function PlusCard({
  width,
  status,
  entrance = "none",
  delay = 0,
}: {
  width: number;
  status?: PlusStatus | null;
  entrance?: PlusCardEntrance;
  delay?: number;
}) {
  const reduceMotion = useReducedMotion();
  const height = width / PLUS_CARD_RATIO;
  const radius = Math.max(4, width * 0.055);
  const inset = width * 0.07;
  const small = width < SMALL;
  const lockupHeight = width * 0.042;
  const topY = inset + (small ? width * 0.06 : lockupHeight / 2);
  const topStart = small
    ? inset + width * 0.16
    : inset + lockupHeight * LOCKUP_RATIO + width * 0.035;
  const lines = [0.36, 0.47, 0.58].map((at) => height * at);
  const trackY = height * 0.69;
  const trackWidth = width - inset * 2;
  const glyph = width * (small ? 0.16 : 0.085);
  const glyphX = width - inset - glyph / 2;
  const glyphY = height - inset - glyph / 2;

  const climbing = !small && status != null && !status.member;
  const progress = climbing ? plusProgress(status) : 0;
  const filled = progress > 0 ? Math.max(progress, 0.03) * trackWidth : 0;

  const move = MOVE_MS[entrance];
  const arrive = useSharedValue(entrance === "none" ? 1 : 0);
  const sheen = useSharedValue(0);
  const fill = useSharedValue(entrance === "none" || reduceMotion ? filled : 0);

  useEffect(() => {
    if (entrance === "none") return;
    arrive.set(
      withDelay(
        delay,
        withTiming(1, {
          duration: reduceMotion ? 220 : move,
          easing: EASE_OUT,
        })
      )
    );
    if (reduceMotion) return;
    sheen.set(
      withDelay(
        delay + move * 0.5,
        withTiming(1, { duration: 1300, easing: Easing.inOut(Easing.cubic) })
      )
    );
  }, [arrive, delay, entrance, move, reduceMotion, sheen]);

  useEffect(() => {
    fill.set(
      reduceMotion
        ? filled
        : withDelay(
            delay + move,
            withTiming(filled, { duration: 800, easing: EASE_OUT })
          )
    );
  }, [delay, fill, filled, move, reduceMotion]);

  const cardStyle = useAnimatedStyle(() => {
    const rest = 1 - arrive.get();
    const opacity = Math.min(1, arrive.get() * 1.6);
    if (reduceMotion || entrance === "none") return { opacity };
    if (entrance === "flip") {
      return {
        opacity,
        transform: [
          { perspective: 900 },
          { rotateY: `${rest * -80}deg` },
          { scale: 0.84 + 0.16 * arrive.get() },
        ],
      };
    }
    return {
      opacity,
      transform: [
        { perspective: 900 },
        { translateY: rest * 32 },
        { rotateX: `${rest * 32}deg` },
      ],
    };
  });

  const sheenStyle = useAnimatedStyle(() => ({
    opacity: sheen.get() > 0 && sheen.get() < 1 ? 1 : 0,
    transform: [
      { translateX: -width * 0.6 + sheen.get() * width * 1.8 },
      { rotate: "18deg" },
    ],
  }));

  const fillStyle = useAnimatedStyle(() => ({ width: fill.get() }));

  const label = !status
    ? "Prydd Plus"
    : status.member
      ? `Prydd Plus card${status.memberSince ? `, member since ${formatMemberMonth(status.memberSince)}` : ""}`
      : `Prydd Plus card, ${formatUsd(status.spentUsd)} of ${formatUsd(status.thresholdUsd)} spent`;

  return (
    <Animated.View
      accessible={!small}
      accessibilityRole="image"
      accessibilityLabel={label}
      // REANIMATED-EXCEPTION + MEASURED-LAYOUT (card size set by the caller)
      style={[{ width, height }, cardStyle]}
    >
      <View
        className="overflow-hidden"
        // MEASURED-LAYOUT (card size set by the caller)
        style={{ width, height, borderRadius: radius }}
      >
        <Svg width={width} height={height}>
          <Defs>
            <LinearGradient id="plus-metal" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor="#F6F6F8" />
              <Stop offset="0.3" stopColor="#CFCFD4" />
              <Stop offset="0.52" stopColor="#EDEDF0" />
              <Stop offset="0.76" stopColor="#B7B7BD" />
              <Stop offset="1" stopColor="#97979E" />
            </LinearGradient>
            <RadialGradient
              id="plus-shine"
              cx={width * 0.18}
              cy={0}
              r={width * 0.9}
              gradientUnits="userSpaceOnUse"
            >
              <Stop offset="0" stopColor="#FFFFFF" stopOpacity={0.6} />
              <Stop offset="1" stopColor="#FFFFFF" stopOpacity={0} />
            </RadialGradient>
            <LinearGradient id="plus-rim" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#FFFFFF" stopOpacity={0.95} />
              <Stop offset="0.5" stopColor="#FFFFFF" stopOpacity={0.25} />
              <Stop offset="1" stopColor="#000000" stopOpacity={0.25} />
            </LinearGradient>
          </Defs>
          <Rect width={width} height={height} fill="url(#plus-metal)" />
          <Rect width={width} height={height} fill="url(#plus-shine)" />

          <Engraving x1={topStart} x2={width - inset} y={topY} />
          {lines.map((y) => (
            <Engraving key={y} x1={inset} x2={width - inset} y={y} />
          ))}
          {!small && <Engraving x1={inset} x2={width - inset} y={trackY} />}

          <PlusGlyph x={glyphX} y={glyphY} size={glyph} />

          <Rect
            x={0.5}
            y={0.5}
            width={width - 1}
            height={height - 1}
            rx={radius - 0.5}
            fill="none"
            stroke="url(#plus-rim)"
            strokeWidth={1}
          />
        </Svg>

        {small ? (
          <Image
            source={MARK}
            // MEASURED-LAYOUT (placed in proportion to the card)
            style={{
              position: "absolute",
              left: inset,
              top: topY - width * 0.06,
              width: width * 0.12,
              height: width * 0.12,
            }}
            contentFit="contain"
          />
        ) : (
          <Image
            source={LOCKUP}
            accessibilityLabel="Prydd"
            // MEASURED-LAYOUT (placed in proportion to the card)
            style={{
              position: "absolute",
              left: inset,
              top: topY - lockupHeight / 2,
              width: lockupHeight * LOCKUP_RATIO,
              height: lockupHeight,
            }}
            contentFit="contain"
          />
        )}

        {climbing && (
          <Animated.View
            // REANIMATED-EXCEPTION + MEASURED-LAYOUT (placed in proportion to the card)
            style={[{ ...FILL, left: inset, top: trackY - 1 }, fillStyle]}
          />
        )}

        {!small && status && (
          <CardStanding status={status} inset={inset} width={width} />
        )}

        <Animated.View
          pointerEvents="none"
          // REANIMATED-EXCEPTION + MEASURED-LAYOUT (sized in proportion to the card)
          style={[
            {
              position: "absolute",
              top: -height * 0.5,
              height: height * 2,
              width: width * 0.36,
            },
            sheenStyle,
          ]}
        >
          <Svg width="100%" height="100%">
            <Defs>
              <LinearGradient id="plus-sheen" x1="0" y1="0" x2="1" y2="0">
                <Stop offset="0" stopColor="#000000" stopOpacity={0} />
                <Stop offset="0.25" stopColor="#000000" stopOpacity={0.06} />
                <Stop offset="0.5" stopColor="#FFFFFF" stopOpacity={0.85} />
                <Stop offset="0.75" stopColor="#000000" stopOpacity={0.06} />
                <Stop offset="1" stopColor="#000000" stopOpacity={0} />
              </LinearGradient>
            </Defs>
            <Rect width="100%" height="100%" fill="url(#plus-sheen)" />
          </Svg>
        </Animated.View>
      </View>
    </Animated.View>
  );
}

/** A cut in the metal: a dark line with the light catching its lower lip. */
function Engraving({ x1, x2, y }: { x1: number; x2: number; y: number }) {
  return (
    <>
      <Line
        x1={x1}
        x2={x2}
        y1={y}
        y2={y}
        stroke="#000000"
        strokeOpacity={0.1}
        strokeWidth={1}
      />
      <Line
        x1={x1}
        x2={x2}
        y1={y + 1}
        y2={y + 1}
        stroke="#FFFFFF"
        strokeOpacity={0.75}
        strokeWidth={1}
      />
    </>
  );
}

/** The plus, pressed into the metal where a card network's mark would sit. */
function PlusGlyph({ x, y, size }: { x: number; y: number; size: number }) {
  const half = size / 2;
  const d = `M ${x - half} ${y} L ${x + half} ${y} M ${x} ${y - half} L ${x} ${y + half}`;
  const stroke = Math.max(1.2, size * 0.11);
  return (
    <>
      <Path
        d={d}
        transform="translate(0, 1)"
        stroke="#FFFFFF"
        strokeOpacity={0.85}
        strokeWidth={stroke}
        strokeLinecap="round"
      />
      <Path
        d={d}
        stroke={INK}
        strokeOpacity={0.82}
        strokeWidth={stroke}
        strokeLinecap="round"
      />
    </>
  );
}

/**
 * Where the Consumer stands, set the way a card sets its expiry: a small
 * label over one value.
 */
function CardStanding({
  status,
  inset,
  width,
}: {
  status: PlusStatus;
  inset: number;
  width: number;
}) {
  const labelSize = Math.max(9, Math.round(width * 0.03));
  const valueSize = Math.round(width * 0.056);
  return (
    <View
      className="absolute"
      // MEASURED-LAYOUT (placed in proportion to the card)
      style={{ left: inset, bottom: inset * 0.9 }}
    >
      <Typography
        weight="600"
        className="uppercase tracking-[1px] text-[#17171A]/60"
        // MEASURED-LAYOUT (type scales with the card)
        style={{ fontSize: labelSize, lineHeight: Math.round(labelSize * 1.2) }}
      >
        {status.member ? "Member since" : "Spent"}
      </Typography>
      <Typography
        weight="600"
        className="mt-0.5 tabular-nums tracking-[-0.2px] text-[#17171A]"
        // MEASURED-LAYOUT (type scales with the card)
        style={{ fontSize: valueSize, lineHeight: Math.round(valueSize * 1.2) }}
      >
        {status.member ? (
          status.memberSince ? (
            formatMemberMonth(status.memberSince)
          ) : (
            "Plus"
          )
        ) : (
          <>
            {formatUsd(status.spentUsd)}
            <Typography weight="600" className="text-[#17171A]/55">
              {` of ${formatUsd(status.thresholdUsd)}`}
            </Typography>
          </>
        )}
      </Typography>
    </View>
  );
}

/**
 * The light a card sits in, so on black it reads as an object rather than a
 * sticker.
 */
export function PlusCardLight({ width }: { width: number }) {
  const height = width / PLUS_CARD_RATIO;
  const w = width * 1.5;
  const h = height * 2.1;
  return (
    <View
      pointerEvents="none"
      className="absolute"
      // MEASURED-LAYOUT (centred on the card)
      style={{
        width: w,
        height: h,
        left: (width - w) / 2,
        top: (height - h) / 2,
      }}
    >
      <Svg
        width="100%"
        height="100%"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <Defs>
          <RadialGradient
            id="plus-pool"
            cx="50"
            cy="45"
            r="50"
            gradientUnits="userSpaceOnUse"
          >
            <Stop offset="0" stopColor="#FFFFFF" stopOpacity={0.1} />
            <Stop offset="0.6" stopColor="#FFFFFF" stopOpacity={0.02} />
            <Stop offset="1" stopColor="#FFFFFF" stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect width="100" height="100" fill="url(#plus-pool)" />
      </Svg>
    </View>
  );
}
