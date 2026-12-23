import { useEffect, useState } from "react";
import { View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, {
  Circle,
  Defs,
  G,
  Image as SvgImage,
  Line,
  LinearGradient,
  RadialGradient,
  Rect,
  Stop,
  Text as SvgText,
} from "react-native-svg";

type PhonePlatform = "ios" | "android";

/** The stage's own coordinate space; the Svg scales it to the width it gets. */
const W = 354;
const H = 300;
const MID_Y = H / 2;
const PHONE_W = 118;
const PHONE_H = 236;
const CROP = 14;
const LEFT_X = -CROP;
const RIGHT_X = W - PHONE_W + CROP;
const LINE_FROM = LEFT_X + PHONE_W + 12;
const LINE_TO = RIGHT_X - 12;

const MARK = require("@/assets/images/logo/prydd-mark-white-2048.png");

/**
 * Two phones cut off by the edges of a dark stage with a line between them:
 * this one on the left, the one that approves on the right. While waiting, a
 * light runs along the line toward the other phone, whose screen shows the
 * Approve button. Once approved, the line lights and a tick lands on it.
 *
 * Decorative. The headline under it carries the meaning.
 */
export function PhoneLinkArt({
  ready,
  thisPlatform,
  otherPlatform,
}: {
  ready: boolean;
  thisPlatform: PhonePlatform;
  otherPlatform: PhonePlatform;
}) {
  const reduceMotion = useReducedMotion();
  const [width, setWidth] = useState(0);
  const tick = useSharedValue(ready ? 1 : 0);
  const run = useSharedValue(0);

  useEffect(() => {
    tick.set(
      ready
        ? reduceMotion
          ? 1
          : withDelay(150, withSpring(1, { damping: 12, stiffness: 170 }))
        : 0
    );
  }, [ready, reduceMotion, tick]);

  useEffect(() => {
    if (reduceMotion || ready) return;
    run.set(
      withRepeat(
        withTiming(1, { duration: 1600, easing: Easing.inOut(Easing.cubic) }),
        -1
      )
    );
  }, [reduceMotion, ready, run]);

  const scale = width / W;
  const runnerStyle = useAnimatedStyle(() => ({
    opacity: (1 - tick.get()) * Math.sin(run.get() * Math.PI),
    transform: [
      {
        translateX: (LINE_FROM + (LINE_TO - LINE_FROM) * run.get()) * scale - 7,
      },
    ],
  }));
  const tickStyle = useAnimatedStyle(() => ({
    opacity: tick.get(),
    transform: [{ scale: 0.5 + tick.get() * 0.5 }],
  }));

  return (
    <View
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      className="aspect-[354/300] w-full overflow-hidden rounded-[32px] bg-[#0B0C0B]"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {width > 0 && (
        <Svg width={width} height={width * (H / W)} viewBox={`0 0 ${W} ${H}`}>
          <Defs>
            <RadialGradient id="stage-glow" cx="0.5" cy="0.5" r="0.5">
              <Stop offset="0" stopColor="#FFFFFF" stopOpacity="0.14" />
              <Stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
            </RadialGradient>
            <LinearGradient id="frame" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor="#5A5D60" />
              <Stop offset="0.45" stopColor="#232526" />
              <Stop offset="1" stopColor="#3C3F41" />
            </LinearGradient>
            <LinearGradient id="glass" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor="#FFFFFF" stopOpacity="0.09" />
              <Stop offset="0.4" stopColor="#FFFFFF" stopOpacity="0" />
            </LinearGradient>
          </Defs>

          <Rect
            x={W / 2 - 150}
            y={MID_Y - 150}
            width={300}
            height={300}
            fill="url(#stage-glow)"
          />

          <Line
            x1={LINE_FROM}
            y1={MID_Y}
            x2={LINE_TO}
            y2={MID_Y}
            stroke="#FFFFFF"
            strokeOpacity={ready ? 0.9 : 0.22}
            strokeWidth={2.5}
            strokeDasharray={ready ? undefined : "1 7"}
            strokeLinecap="round"
          />
          <Circle cx={LINE_FROM} cy={MID_Y} r={5} fill="#FFFFFF" />
          <Circle
            cx={LINE_TO}
            cy={MID_Y}
            r={5}
            fill="#FFFFFF"
            fillOpacity={ready ? 1 : 0.35}
          />

          <Phone x={LEFT_X} platform={thisPlatform}>
            <Mark x={LEFT_X} />
          </Phone>

          <Phone x={RIGHT_X} platform={otherPlatform}>
            {ready ? <Mark x={RIGHT_X} /> : <ApproveScreen x={RIGHT_X} />}
          </Phone>
        </Svg>
      )}

      <Animated.View
        style={runnerStyle}
        className="absolute left-0 top-1/2 -mt-[7px] size-3.5 rounded-full bg-white shadow-lg shadow-white"
      />

      <View
        pointerEvents="none"
        className="absolute inset-0 items-center justify-center"
      >
        <Animated.View
          style={tickStyle}
          className="size-16 items-center justify-center rounded-full bg-white shadow-2xl shadow-white/60"
        >
          <Ionicons name="checkmark" size={34} color="#0B0C0B" />
        </Animated.View>
      </View>
    </View>
  );
}

function Mark({ x }: { x: number }) {
  return (
    <SvgImage
      href={MARK}
      x={x + PHONE_W / 2 - 15}
      y={MID_Y - 15}
      width={30}
      height={30}
    />
  );
}

/** A phone body: brushed frame, black glass, and the platform's camera cut-out. */
function Phone({
  x,
  platform,
  children,
}: {
  x: number;
  platform: PhonePlatform;
  children: React.ReactNode;
}) {
  const y = MID_Y - PHONE_H / 2;
  const bezel = 6;
  return (
    <G>
      <Rect
        x={x}
        y={y}
        width={PHONE_W}
        height={PHONE_H}
        rx={28}
        fill="url(#frame)"
      />
      <Rect
        x={x + 2.5}
        y={y + 2.5}
        width={PHONE_W - 5}
        height={PHONE_H - 5}
        rx={25.5}
        fill="#050505"
      />
      <Rect
        x={x + bezel}
        y={y + bezel}
        width={PHONE_W - bezel * 2}
        height={PHONE_H - bezel * 2}
        rx={22}
        fill="#121313"
      />
      {children}
      {platform === "ios" ? (
        <Rect
          x={x + PHONE_W / 2 - 17}
          y={y + 13}
          width={34}
          height={10}
          rx={5}
          fill="#000000"
        />
      ) : (
        <Circle cx={x + PHONE_W / 2} cy={y + 18} r={4} fill="#000000" />
      )}
      <Rect
        x={x + bezel}
        y={y + bezel}
        width={PHONE_W - bezel * 2}
        height={PHONE_H - bezel * 2}
        rx={22}
        fill="url(#glass)"
      />
    </G>
  );
}

/** The approve screen in miniature, so it reads as "the other phone is asked". */
function ApproveScreen({ x }: { x: number }) {
  const left = x + 15;
  const top = MID_Y - PHONE_H / 2;
  const inner = PHONE_W - 30;
  return (
    <G>
      <Rect x={left} y={top + 40} width={66} height={7} rx={3.5} fill="#FFF" />
      <Rect x={left} y={top + 51} width={46} height={7} rx={3.5} fill="#FFF" />
      <Rect
        x={left}
        y={top + 68}
        width={inner}
        height={26}
        rx={9}
        fill="#FFFFFF"
        fillOpacity={0.12}
      />
      {[0, 1, 2].map((i) => (
        <Rect
          key={i}
          x={left}
          y={top + 104 + i * 12}
          width={[inner, inner - 18, inner - 34][i]}
          height={5}
          rx={2.5}
          fill="#FFFFFF"
          fillOpacity={0.22}
        />
      ))}
      <Rect
        x={left}
        y={top + PHONE_H - 46}
        width={inner}
        height={22}
        rx={11}
        fill="#FFFFFF"
      />
      <SvgText
        x={left + inner / 2}
        y={top + PHONE_H - 31.5}
        fontSize={9}
        fontWeight="700"
        fill="#0B0C0B"
        textAnchor="middle"
      >
        Approve
      </SvgText>
    </G>
  );
}
