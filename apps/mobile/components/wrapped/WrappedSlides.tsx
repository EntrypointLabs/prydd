import React, { useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { Image } from "expo-image";
import Animated, {
  cubicBezier,
  useReducedMotion,
} from "react-native-reanimated";

import { TokenMark } from "@/components/ui/atoms/TokenMark";
import { Typography } from "@/components/ui/atoms/Typography";
import {
  Illustration,
  type IllustrationName,
} from "@/components/ui/feature/Illustration";
import { RollingText } from "@/components/ui/motion/RollingText";
import { Wash } from "@/components/ui/organisms/home/StatusCard";
import { Enter } from "@/components/wrapped/motion";
import { PryddMark } from "@/components/wrapped/PryddMark";
import { PryddTree } from "@/components/wrapped/PryddTree";
import { FESTIVE, soft, type World } from "@/components/wrapped/worlds";
import { BANK_LOGOS } from "@/utils/bankLogos";
import { cn } from "@/utils/cn";
import {
  withoutOrphan,
  wrappedSummary,
  wrappedUsd,
  type WrappedFact,
  type WrappedPersonaKey,
  type WrappedSlide,
  type WrappedStats,
} from "@/utils/wrapped";

const DISPLAY = "Montserrat_900Black";
const PLATE_INK = "#0E0F0C";
/** What a page keeps clear on each side, and so the room its type has. */
const GUTTER = 25;
const EASE = cubicBezier(0.2, 0.8, 0.2, 1);

// Montserrat Black capitals, tracked as below, run about this share of the
// size wide. Sizing from it keeps the line box as tall as the type; letting
// the text shrink itself leaves the box at the size that did not fit.
const CAP_WIDTH = 0.66;
const FIGURE_WIDTH = 0.7;

type Align = "left" | "center" | "right";
const ALIGN: Record<Align, string> = {
  left: "",
  center: "text-center",
  right: "text-right",
};

const useRoom = () => useWindowDimensions().width - GUTTER * 2;

/** A small tracked label. */
function Label({
  world,
  color,
  children,
}: {
  world: World;
  color?: string;
  children: string;
}) {
  return (
    <Typography
      weight="600"
      className="text-[12px] uppercase leading-[16px] tracking-[2.4px]"
      // DYNAMIC-COLOR: a page takes its ink from the wash it is set on.
      style={{ color: color ?? soft(world) }}
    >
      {children}
    </Typography>
  );
}

function Caption({
  world,
  align = "left",
  children,
}: {
  world: World;
  align?: Align;
  children: string;
}) {
  return (
    <Typography
      weight="600"
      className={cn(
        "text-[26px] leading-[31px] tracking-[-0.6px]",
        ALIGN[align]
      )}
      // DYNAMIC-COLOR (the page's own ink)
      style={{ color: world.ink }}
    >
      {withoutOrphan(children)}
    </Typography>
  );
}

function Note({
  world,
  align = "left",
  children,
}: {
  world: World;
  align?: Align;
  children: string;
}) {
  return (
    <Typography
      weight="500"
      className={cn("text-[15px] leading-[21px]", ALIGN[align])}
      // DYNAMIC-COLOR (the page's own ink, softened)
      style={{ color: soft(world) }}
    >
      {withoutOrphan(children)}
    </Typography>
  );
}

/** Words set as large as the room allows, over at most `lines` lines. */
function Display({
  color,
  size,
  room,
  lines = 1,
  align = "left",
  children,
}: {
  color: string;
  size: number;
  room: number;
  lines?: 1 | 2;
  align?: Align;
  children: string;
}) {
  const wraps = lines === 2 && children.includes(" ");
  const longest = Math.max(...children.split(" ").map((word) => word.length));
  const perLine = wraps
    ? Math.max(longest, Math.ceil(children.length / 2) + 2)
    : children.length;
  const fitted = Math.min(size, room / (perLine * CAP_WIDTH));
  return (
    <Typography
      accessibilityRole="header"
      numberOfLines={wraps ? 2 : 1}
      adjustsFontSizeToFit
      minimumFontScale={0.6}
      className={cn("uppercase", ALIGN[align])}
      // DYNAMIC-COLOR + MEASURED-LAYOUT (ink set by the caller; type fitted to the room)
      style={{
        color,
        fontFamily: DISPLAY,
        fontSize: fitted,
        lineHeight: fitted * 1.02,
        letterSpacing: -fitted * 0.035,
      }}
    >
      {children}
    </Typography>
  );
}

/** A figure that rolls into place, as large as its length allows. */
function Figure({
  text,
  color,
  size,
  room,
}: {
  text: string;
  color: string;
  size: number;
  room: number;
}) {
  // Each character rolls in its own clipped box, and tightening the tracking
  // would shave the right edge off every one of them.
  const fitted = Math.min(size, room / (text.length * FIGURE_WIDTH));
  return (
    <RollingText
      text={text}
      startAt={6}
      // DYNAMIC-COLOR + MEASURED-LAYOUT (ink set by the caller; type fitted to the room)
      style={{
        color,
        fontFamily: DISPLAY,
        fontSize: fitted,
        lineHeight: fitted * 1.04,
      }}
    />
  );
}

/** Two figures side by side, each with what it measures. */
function Facts({
  world,
  facts,
  center,
}: {
  world: World;
  facts: WrappedFact[];
  center?: boolean;
}) {
  return (
    <View className={cn("mt-7 flex-row gap-9", center && "justify-center")}>
      {facts.map((fact) => (
        <View key={fact.label} className={cn(center && "items-center")}>
          <Typography
            // DYNAMIC-COLOR (the page's own ink; the display face has no Typography weight)
            style={{
              color: world.ink,
              fontFamily: DISPLAY,
              fontSize: 32,
              lineHeight: 36,
              letterSpacing: -1,
            }}
          >
            {fact.value}
          </Typography>
          <Note world={world}>{fact.label}</Note>
        </View>
      ))}
    </View>
  );
}

/**
 * One of the app's illustrations as a page's hero. It lands with a spring and
 * then drifts a little, so the page is never quite still.
 */
function Art({
  name,
  size,
  step = 0,
  tilt = "0deg",
}: {
  name: IllustrationName;
  size: number;
  step?: number;
  tilt?: string;
}) {
  const still = useReducedMotion();
  const drift = still
    ? undefined
    : {
        animationName: {
          "0%": { transform: [{ translateY: 0 }] },
          "50%": { transform: [{ translateY: -9 }] },
          "100%": { transform: [{ translateY: 0 }] },
        },
        animationDuration: "5200ms",
        animationDelay: `${900 + step * 110}ms`,
        animationIterationCount: "infinite",
        animationTimingFunction: "ease-in-out",
      };
  return (
    <Enter step={step} from="small">
      <Animated.View style={drift as never}>
        <View
          // MEASURED-LAYOUT (tilt set by the caller)
          style={{ transform: [{ rotate: tilt }] }}
        >
          <Illustration name={name} size={size} />
        </View>
      </Animated.View>
    </Enter>
  );
}

function IntroSlide({ world, year }: { world: World; year: number }) {
  const { width } = useWindowDimensions();
  return (
    <View className="flex-1 items-center justify-center px-7">
      <PryddTree
        width={Math.min(width * 0.5, 210)}
        color={world.ink}
        star={FESTIVE[1]}
        lights={FESTIVE}
        grow
      />
      <View className="mt-12 items-center">
        <Enter step={6}>
          <Label world={world}>Prydd Wrapped</Label>
        </Enter>
        <Enter step={7}>
          <Typography
            accessibilityRole="header"
            className="mt-3 text-center uppercase"
            // DYNAMIC-COLOR (the page's own ink; the display face has no Typography weight)
            style={{
              color: world.ink,
              fontFamily: DISPLAY,
              fontSize: 68,
              lineHeight: 66,
              letterSpacing: -2.4,
            }}
          >
            {`Your\n${year}`}
          </Typography>
        </Enter>
        <Enter step={9} from="fade">
          <View className="mt-5">
            <Note world={world}>A year of your money, moving.</Note>
          </View>
        </Enter>
      </View>
    </View>
  );
}

/** The day it began: the art above, the date set large under it. */
function JoinedSlide({
  world,
  slide,
}: {
  world: World;
  slide: Extract<WrappedSlide, { kind: "joined" }>;
}) {
  const { width } = useWindowDimensions();
  const room = useRoom();
  return (
    <View className="flex-1 px-7 pb-20">
      <View className="flex-1 items-center justify-center">
        <Art name="invite" size={Math.min(width * 0.74, 310)} tilt="-6deg" />
      </View>
      <Enter step={2} from="fade">
        <Label world={world}>It started on</Label>
      </Enter>
      <Enter step={3}>
        <View className="mt-2">
          <Display color={world.ink} size={104} room={room}>
            {`${slide.month} ${slide.day}`}
          </Display>
        </View>
      </Enter>
      <Enter step={4}>
        <View className="mt-1 max-w-[300px]">
          <Caption world={world}>the day your first money moved</Caption>
        </View>
      </Enter>
      <Enter step={6} from="fade">
        <View className="mt-3">
          <Note world={world}>{slide.note}</Note>
        </View>
      </Enter>
    </View>
  );
}

/** The count up top, and the art running off the bottom corner. */
function MovesSlide({
  world,
  slide,
}: {
  world: World;
  slide: Extract<WrappedSlide, { kind: "figure" }>;
}) {
  const { width } = useWindowDimensions();
  const room = useRoom();
  const art = Math.min(width * 0.92, 390);
  return (
    <View className="flex-1 px-7 pt-6">
      <View
        className="absolute"
        // MEASURED-LAYOUT (placed from the art's size, which follows the screen width)
        style={{ right: -art * 0.16, bottom: art * 0.06 }}
      >
        <Art name="convert" size={art} step={2} tilt="8deg" />
      </View>
      <Figure text={slide.figure} color={world.ink} size={190} room={room} />
      <Enter step={3}>
        <View className="mt-1 max-w-[300px]">
          <Caption world={world}>{slide.caption}</Caption>
        </View>
      </Enter>
      <Enter step={5} from="fade">
        <View className="mt-3">
          <Note world={world}>{slide.note}</Note>
        </View>
      </Enter>
    </View>
  );
}

/** The year's total, and one bar cut into where it went. */
function MovedSlide({
  world,
  slide,
}: {
  world: World;
  slide: Extract<WrappedSlide, { kind: "moved" }>;
}) {
  const room = useRoom();
  const tints = [world.ink, `${world.ink}73`, `${world.ink}2E`];
  const still = useReducedMotion();
  const grow = still
    ? {}
    : {
        transformOrigin: "left",
        animationName: {
          from: { transform: [{ scaleX: 0.02 }] },
          to: { transform: [{ scaleX: 1 }] },
        },
        animationDuration: "900ms",
        animationDelay: "620ms",
        animationFillMode: "backwards",
        animationTimingFunction: EASE,
      };
  return (
    <View className="flex-1 justify-center px-7">
      <View className="items-center">
        <Art name="limit" size={170} />
        <View className="mt-6">
          <Enter step={2} from="fade">
            <Label world={world}>You moved</Label>
          </Enter>
        </View>
        <View className="mt-2">
          <Figure
            text={slide.figure}
            color={world.ink}
            size={116}
            room={room}
          />
        </View>
        <Enter step={3}>
          <Caption world={world} align="center">
            through Prydd this year
          </Caption>
        </Enter>
      </View>

      <Animated.View
        className="mt-10 h-[16px] flex-row gap-[3px] overflow-hidden rounded-full"
        style={grow as never}
      >
        {slide.parts.map((part, index) => (
          <View
            key={part.label}
            // MEASURED-LAYOUT + DYNAMIC-COLOR (each part's share; tints of the page's ink)
            style={{ flex: part.share, backgroundColor: tints[index % 3] }}
          />
        ))}
      </Animated.View>
      <View className="mt-5 gap-[14px]">
        {slide.parts.map((part, index) => (
          <Enter key={part.label} step={7 + index}>
            <View className="flex-row items-center justify-between">
              <View className="flex-row items-center gap-[10px]">
                <View
                  className="size-[10px] rounded-full"
                  // DYNAMIC-COLOR (tints of the page's ink)
                  style={{ backgroundColor: tints[index % 3] }}
                />
                <Note world={world}>{part.label}</Note>
              </View>
              <Typography
                weight="700"
                className="text-[17px] leading-[22px] tracking-[-0.3px]"
                // DYNAMIC-COLOR (the page's own ink)
                style={{ color: world.ink }}
              >
                {part.value}
              </Typography>
            </View>
          </Enter>
        ))}
      </View>
    </View>
  );
}

/** The busiest day of the week or month of the year, as a wall of columns. */
function RhythmSlide({
  world,
  slide,
}: {
  world: World;
  slide: Extract<WrappedSlide, { kind: "rhythm" }>;
}) {
  const room = useRoom();
  const { height } = useWindowDimensions();
  const still = useReducedMotion();
  const few = slide.bars.length <= 7;
  const area = Math.min(height * 0.36, 320);
  const peak = Math.max(...slide.bars, 1);
  const gap = few ? 8 : 5;
  return (
    <View className="flex-1 justify-between px-7 pb-16 pt-8">
      <View>
        <Enter step={0}>
          <Display color={world.ink} size={76} room={room}>
            {slide.headline}
          </Display>
        </Enter>
        <Enter step={1}>
          <View className="mt-1 max-w-[300px]">
            <Caption world={world}>{slide.caption}</Caption>
          </View>
        </Enter>
        <Enter step={3} from="fade">
          <View className="mt-3">
            <Note world={world}>{slide.note}</Note>
          </View>
        </Enter>
      </View>
      <View>
        <View
          className="flex-row items-end"
          // MEASURED-LAYOUT (a share of the screen height; the gap depends on how many bars)
          style={{ height: area, gap }}
          accessible
          accessibilityLabel={`${slide.headline} ${slide.caption}`}
        >
          {slide.bars.map((count, place) => {
            const top = place === slide.top;
            const grow = {
              height: Math.max(few ? 14 : 6, (count / peak) * area),
              backgroundColor: top ? world.ink : `${world.ink}1F`,
              borderRadius: few ? 14 : 6,
              ...(still
                ? {}
                : {
                    transformOrigin: "bottom",
                    animationName: {
                      from: { transform: [{ scaleY: 0.02 }] },
                      to: { transform: [{ scaleY: 1 }] },
                    },
                    animationDuration: "720ms",
                    animationDelay: `${260 + place * (few ? 60 : 38)}ms`,
                    animationFillMode: "backwards",
                    animationTimingFunction: EASE,
                  }),
            };
            return (
              <View key={place} className="shrink-0 grow basis-0 justify-end">
                <Animated.View style={grow as never} />
              </View>
            );
          })}
        </View>
        <View
          className="mt-3 flex-row"
          // MEASURED-LAYOUT (the gap depends on how many bars)
          style={{ gap }}
        >
          {slide.bars.map((_, place) => (
            <View key={place} className="shrink-0 grow basis-0 items-center">
              <Typography
                weight="700"
                className="text-[12px] leading-[15px]"
                // DYNAMIC-COLOR (the page's own ink, at full strength on the busiest bar)
                style={{
                  color: place === slide.top ? world.ink : soft(world),
                }}
              >
                {slide.labels[place]}
              </Typography>
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}

/** Money arriving: everything on the centre line, the pot first. */
function ReceivedSlide({
  world,
  slide,
}: {
  world: World;
  slide: Extract<WrappedSlide, { kind: "figure" }>;
}) {
  const { width } = useWindowDimensions();
  const room = useRoom();
  return (
    <View className="flex-1 items-center justify-center px-7 pb-10">
      <Art name="jar" size={Math.min(width * 0.66, 280)} />
      <View className="mt-4">
        <Figure text={slide.figure} color={world.ink} size={132} room={room} />
      </View>
      <Enter step={4}>
        <Caption world={world} align="center">
          {slide.caption}
        </Caption>
      </Enter>
      <Enter step={6} from="fade">
        <View className="mt-3">
          <Note world={world} align="center">
            {slide.note}
          </Note>
        </View>
      </Enter>
    </View>
  );
}

/** The people paid: the shared bowl in from the left, the count set right. */
function PeopleSlide({
  world,
  slide,
}: {
  world: World;
  slide: Extract<WrappedSlide, { kind: "figure" }>;
}) {
  const { width } = useWindowDimensions();
  const room = useRoom();
  const art = Math.min(width * 0.9, 380);
  return (
    <View className="flex-1 justify-end px-7 pb-20">
      <View
        className="absolute"
        // MEASURED-LAYOUT (placed from the art's size, which follows the screen width)
        style={{ left: -art * 0.2, top: art * 0.02 }}
      >
        <Art name="group" size={art} tilt="-5deg" />
      </View>
      <View className="items-end">
        <Figure text={slide.figure} color={world.ink} size={176} room={room} />
        <Enter step={3}>
          <View className="mt-1 max-w-[300px]">
            <Caption world={world} align="right">
              {slide.caption}
            </Caption>
          </View>
        </Enter>
        <Enter step={5} from="fade">
          <View className="mt-3">
            <Note world={world} align="right">
              {slide.note}
            </Note>
          </View>
        </Enter>
      </View>
    </View>
  );
}

/** What went into Earn, centred over the pot it grew in. */
function EarnSlide({
  world,
  slide,
}: {
  world: World;
  slide: Extract<WrappedSlide, { kind: "figure" }>;
}) {
  const { width } = useWindowDimensions();
  const room = useRoom();
  return (
    <View className="flex-1 items-center px-7 pt-8">
      <Figure text={slide.figure} color={world.ink} size={140} room={room} />
      <Enter step={3}>
        <Caption world={world} align="center">
          {slide.caption}
        </Caption>
      </Enter>
      <Enter step={5} from="fade">
        <View className="mt-3">
          <Note world={world} align="center">
            {slide.note}
          </Note>
        </View>
      </Enter>
      <View className="flex-1 items-center justify-center pb-10">
        <Art name="grow" size={Math.min(width * 0.82, 340)} step={2} />
      </View>
    </View>
  );
}

// Bank and merchant logos come as small files; past this they blur.
const PLATE = 60;

/** A logo on a white plate, with initials where the logo cannot be had. */
function LogoPlate({
  source,
  name,
}: {
  source: number | { uri: string } | null;
  name: string;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <View
      className="items-center justify-center overflow-hidden rounded-full border border-black/10 bg-white"
      // MEASURED-LAYOUT (the plate size the logo and the letters scale from)
      style={{ width: PLATE, height: PLATE }}
    >
      {source && !failed ? (
        <Image
          source={source}
          // MEASURED-LAYOUT (scaled from the plate size)
          style={{ width: PLATE * 0.62, height: PLATE * 0.62 }}
          contentFit="contain"
          onError={() => setFailed(true)}
        />
      ) : (
        <Typography
          // MEASURED-LAYOUT (scaled from the plate size; the display face has no Typography weight)
          style={{
            color: PLATE_INK,
            fontFamily: DISPLAY,
            fontSize: PLATE * 0.34,
          }}
        >
          {name.slice(0, 2).toUpperCase()}
        </Typography>
      )}
    </View>
  );
}

/** The bank the naira went to, as a card, with the cash machine beside it. */
function BankSlide({
  world,
  slide,
  stats,
}: {
  world: World;
  slide: Extract<WrappedSlide, { kind: "mark" }>;
  stats: WrappedStats;
}) {
  const room = useRoom();
  const logo = stats.bank.top?.logoKey
    ? ((BANK_LOGOS[stats.bank.top.logoKey] as number | undefined) ?? null)
    : null;
  return (
    <View className="flex-1 justify-center px-7">
      <View>
        <Enter step={0} from="small">
          <View className="aspect-[1.62] w-full -rotate-3 justify-between rounded-[28px] bg-white p-5">
            <LogoPlate source={logo} name={slide.headline} />
            <Display color={PLATE_INK} size={52} room={room - 44} lines={2}>
              {slide.headline}
            </Display>
          </View>
        </Enter>
        <View className="absolute -right-5 -top-16">
          <Art name="atm" size={170} step={2} tilt="8deg" />
        </View>
      </View>
      <View className="mt-12">
        <Enter step={3}>
          <View className="max-w-[310px]">
            <Caption world={world}>{slide.caption}</Caption>
          </View>
        </Enter>
        <Enter step={5}>
          <Facts world={world} facts={slide.facts} />
        </Enter>
      </View>
    </View>
  );
}

/** The checkout paid most, as its receipt, with the stall it came from. */
function MerchantSlide({
  world,
  slide,
  stats,
}: {
  world: World;
  slide: Extract<WrappedSlide, { kind: "mark" }>;
  stats: WrappedStats;
}) {
  const room = useRoom();
  const top = stats.payments.top;
  const lines = top
    ? [
        { label: "Payments", value: top.count.toLocaleString("en-US") },
        { label: "Paid here", value: wrappedUsd(top.usd) },
      ]
    : [];
  return (
    <View className="flex-1 justify-center px-7">
      <View>
        <Enter step={0} from="small">
          <View className="w-[72%] -rotate-3 items-center rounded-[14px] bg-white px-5 pb-5 pt-6">
            <LogoPlate
              source={top?.logoUrl ? { uri: top.logoUrl } : null}
              name={slide.headline}
            />
            <View className="mt-3 w-full">
              <Display
                color={PLATE_INK}
                size={28}
                room={room * 0.72 - 44}
                lines={2}
                align="center"
              >
                {slide.headline}
              </Display>
            </View>
            <View className="mt-4 w-full border-t border-dashed border-black/25 pt-3">
              {lines.map((line) => (
                <View
                  key={line.label}
                  className="flex-row items-baseline justify-between py-[5px]"
                >
                  <Typography
                    weight="500"
                    className="text-[14px] leading-[19px] text-[#0E0F0C]/60"
                  >
                    {line.label}
                  </Typography>
                  <Typography
                    weight="700"
                    className="text-[16px] leading-[21px] text-[#0E0F0C]"
                  >
                    {line.value}
                  </Typography>
                </View>
              ))}
            </View>
          </View>
        </Enter>
        <View className="absolute -right-4 -top-10">
          <Art name="lend" size={150} step={2} tilt="6deg" />
        </View>
      </View>
      <View className="mt-14">
        <Enter step={3}>
          <View className="max-w-[310px]">
            <Caption world={world}>{slide.caption}</Caption>
          </View>
        </Enter>
        <Enter step={5}>
          <Facts world={world} facts={slide.facts} />
        </Enter>
      </View>
    </View>
  );
}

const TOKEN_SIZE = 124;

/** The token traded most, at the centre of its own ripples. */
function TokenSlide({
  world,
  slide,
  stats,
}: {
  world: World;
  slide: Extract<WrappedSlide, { kind: "mark" }>;
  stats: WrappedStats;
}) {
  const room = useRoom();
  const still = useReducedMotion();
  const top = stats.swaps.top;
  return (
    <View className="flex-1 items-center justify-center px-7">
      <View
        className="items-center justify-center"
        // MEASURED-LAYOUT (scaled from the token size the ripples also use)
        style={{ width: TOKEN_SIZE * 2.2, height: TOKEN_SIZE * 2.2 }}
      >
        {[0, 1].map((ring) => {
          const ripple = {
            position: "absolute",
            width: TOKEN_SIZE,
            height: TOKEN_SIZE,
            borderRadius: TOKEN_SIZE / 2,
            borderWidth: 2,
            borderColor: world.ink,
            opacity: still ? 0.14 : 0,
            transform: [{ scale: still ? 1.4 + ring * 0.4 : 1 }],
            ...(still
              ? null
              : {
                  animationName: {
                    from: { opacity: 0.32, transform: [{ scale: 1 }] },
                    to: { opacity: 0, transform: [{ scale: 2.2 }] },
                  },
                  animationDuration: "2600ms",
                  animationDelay: `${600 + ring * 1300}ms`,
                  animationIterationCount: "infinite",
                  animationTimingFunction: "ease-out",
                }),
          };
          return <Animated.View key={ring} style={ripple as never} />;
        })}
        <Enter step={0} from="small">
          {top ? (
            <TokenMark
              mint={top.mint}
              label={top.symbol}
              iconUrl={top.iconUrl}
              size={TOKEN_SIZE}
            />
          ) : null}
        </Enter>
      </View>
      <Enter step={2}>
        <Display color={world.ink} size={104} room={room} align="center">
          {slide.headline}
        </Display>
      </Enter>
      <Enter step={3}>
        <Caption world={world} align="center">
          {slide.caption}
        </Caption>
      </Enter>
      <Enter step={5}>
        <Facts world={world} facts={slide.facts} center />
      </Enter>
    </View>
  );
}

/** The illustration that stands for each name. */
const PERSONA_ART: Record<WrappedPersonaKey, IllustrationName> = {
  connector: "group",
  bridge: "atm",
  regular: "lend",
  trader: "convert",
  grower: "grow",
  collector: "jar",
  explorer: "name",
  owl: "split",
  heavyweight: "limit",
  metronome: "calendar",
  pioneer: "invite",
};

function PersonaSlide({
  world,
  slide,
  year,
}: {
  world: World;
  slide: Extract<WrappedSlide, { kind: "persona" }>;
  year: number;
}) {
  const { width } = useWindowDimensions();
  const room = useRoom();
  const [article, ...rest] = slide.persona.title.split(" ");
  return (
    <View className="flex-1 items-center px-7 pb-16 pt-6">
      <Enter step={0} from="fade">
        <Label world={world}>{`In ${year} you were`}</Label>
      </Enter>
      <View className="flex-1 items-center justify-center">
        <Art
          name={PERSONA_ART[slide.persona.key]}
          size={Math.min(width * 0.78, 330)}
          step={2}
        />
      </View>
      <Enter step={5}>
        <Display color={soft(world)} size={34} room={room} align="center">
          {article}
        </Display>
      </Enter>
      <Enter step={6}>
        <Display
          color={world.ink}
          size={88}
          room={room}
          lines={2}
          align="center"
        >
          {rest.join(" ")}
        </Display>
      </Enter>
      <Enter step={9} from="fade">
        <View className="mt-4 max-w-[300px]">
          <Caption world={world} align="center">
            {slide.persona.line}
          </Caption>
        </View>
      </Enter>
    </View>
  );
}

// The story sets the card 21 points in from each edge of the screen.
const CARD_GUTTER = 21;

/**
 * The card that leaves the app, on the wash of who they were. It says how
 * the year went and nothing about how much: no balance, no dollar or naira
 * figure, no name of anyone paid.
 */
export const WrappedShareCard = React.forwardRef<
  View,
  {
    stats: WrappedStats;
    persona: { key: WrappedPersonaKey; title: string };
    world: World;
  }
>(function WrappedShareCard({ stats, persona, world }, ref) {
  const { width } = useWindowDimensions();
  const room = width - CARD_GUTTER * 2 - 48;
  const rows = wrappedSummary(stats);
  const [article, ...rest] = persona.title.split(" ");
  return (
    <View
      ref={ref}
      collapsable={false}
      className="w-full overflow-hidden rounded-[32px] px-6 pb-6 pt-6"
      // DYNAMIC-COLOR (the card's own colour)
      style={{ backgroundColor: world.bg }}
    >
      {world.scene ? <Wash scene={world.scene} /> : null}
      <View className="flex-row items-center justify-between">
        <View className="flex-row items-center gap-2">
          <PryddMark size={18} color={world.ink} />
          <Label world={world} color={world.ink}>
            Wrapped
          </Label>
        </View>
        <Typography
          // DYNAMIC-COLOR (the card's own ink; the display face has no Typography weight)
          style={{
            color: world.ink,
            fontFamily: DISPLAY,
            fontSize: 15,
            letterSpacing: -0.3,
          }}
        >
          {stats.year}
        </Typography>
      </View>

      <View className="items-center">
        <Illustration name={PERSONA_ART[persona.key]} size={104} />
      </View>
      <View>
        <Display color={soft(world)} size={22} room={room}>
          {article}
        </Display>
        <Display color={world.ink} size={54} room={room} lines={2}>
          {rest.join(" ")}
        </Display>
      </View>

      <View className="mt-3">
        {rows.map((row, index) => (
          <View
            key={row.label}
            className={cn(
              "flex-row items-baseline justify-between py-[9px]",
              index > 0 && "border-t"
            )}
            // DYNAMIC-COLOR (the card's own ink, faint)
            style={{ borderColor: `${world.ink}1F` }}
          >
            <Note world={world}>{row.label}</Note>
            <Typography
              weight="700"
              numberOfLines={1}
              className="max-w-[60%] text-[17px] leading-[22px] tracking-[-0.3px]"
              // DYNAMIC-COLOR (the card's own ink)
              style={{ color: world.ink }}
            >
              {row.value}
            </Typography>
          </View>
        ))}
      </View>

      <View className="mt-3 flex-row items-end justify-between">
        <Typography
          weight="500"
          className="text-[12px] leading-[16px]"
          // DYNAMIC-COLOR (the card's own ink, softened)
          style={{ color: soft(world) }}
        >
          prydd.co
        </Typography>
        <PryddTree
          width={44}
          color={world.ink}
          star={FESTIVE[0]}
          lights={FESTIVE}
        />
      </View>
    </View>
  );
});

/** What sits behind a page's words: the wash it is set on. */
export function WrappedBackdrop({ world }: { world: World }) {
  return (
    <View
      className="absolute inset-0 overflow-hidden"
      // DYNAMIC-COLOR (the page's own colour)
      style={{ backgroundColor: world.bg }}
    >
      {world.scene ? <Wash scene={world.scene} /> : null}
    </View>
  );
}

export function WrappedSlideView({
  slide,
  world,
  stats,
}: {
  slide: Exclude<WrappedSlide, { kind: "summary" }>;
  world: World;
  stats: WrappedStats;
}) {
  switch (slide.kind) {
    case "intro":
      return <IntroSlide world={world} year={stats.year} />;
    case "joined":
      return <JoinedSlide world={world} slide={slide} />;
    case "moved":
      return <MovedSlide world={world} slide={slide} />;
    case "rhythm":
      return <RhythmSlide world={world} slide={slide} />;
    case "figure":
      if (slide.id === "moves")
        return <MovesSlide world={world} slide={slide} />;
      if (slide.id === "people")
        return <PeopleSlide world={world} slide={slide} />;
      if (slide.id === "received")
        return <ReceivedSlide world={world} slide={slide} />;
      return <EarnSlide world={world} slide={slide} />;
    case "mark":
      if (slide.id === "bank")
        return <BankSlide world={world} slide={slide} stats={stats} />;
      if (slide.id === "merchant")
        return <MerchantSlide world={world} slide={slide} stats={stats} />;
      return <TokenSlide world={world} slide={slide} stats={stats} />;
    case "persona":
      return <PersonaSlide world={world} slide={slide} year={stats.year} />;
  }
}
