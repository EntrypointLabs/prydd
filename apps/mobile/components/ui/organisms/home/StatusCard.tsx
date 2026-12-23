import React from "react";
import { View } from "react-native";
import Svg, {
  Defs,
  Ellipse,
  LinearGradient,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";

import { Illustration } from "@/components/ui/feature/Illustration";
import {
  StatusIllustration,
  type StatusScene,
} from "@/components/ui/atoms/StatusIllustration";
import { Typography } from "@/components/ui/atoms/Typography";
import { PlusCard } from "@/components/plus/PlusCard";
import { PryddTree } from "@/components/wrapped/PryddTree";
import { FESTIVE } from "@/components/wrapped/worlds";
import { cn } from "@/utils/cn";

/** The illustration's own proportions, 240 by 160. */
const ART_WIDTH = 88;
export const STATUS_CARD_HEIGHT = 80;

/** Each scene's wash, light to deep, so pages read apart as they swipe past. */
export type StatusArt =
  | StatusScene
  | "name"
  | "invite"
  | "convert"
  | "risk"
  | "error"
  | "held"
  | "plus"
  | "wrapped";

/** Plus is the one dark banner, in the black it wears everywhere else. */
const DARK: ReadonlySet<StatusArt> = new Set(["plus", "wrapped"]);

/** Snow behind the Wrapped banner's tree: place and size, in the card's points. */
const SNOW: readonly [number, number, number][] = [
  [8, 14, 2],
  [30, 58, 1.5],
  [52, 22, 2.5],
  [70, 66, 1.5],
  [84, 10, 2],
  [18, 40, 1.5],
  [62, 44, 2],
  [40, 8, 1.5],
];

const WASH: Record<StatusArt, [string, string, string]> = {
  "empty-account": ["#E3E9ED", "#D3DDE3", "#C3D1D9"],
  earn: ["#E1F1E7", "#CBE6D6", "#B4D9C3"],
  bank: ["#E3E8F7", "#CDD6F0", "#B7C4E8"],
  clock: ["#ECE6F6", "#DCD1EE", "#CABCE5"],
  passkey: ["#F5E6DE", "#EED4C6", "#E5C0AD"],
  payment: ["#E0EFF2", "#C9E3E8", "#B1D5DD"],
  phone: ["#F4E2E6", "#EACCD3", "#DFB5BF"],
  name: ["#F5E7DA", "#EEDAC6", "#E5C9AD"],
  invite: ["#F6EDD8", "#F1E2BF", "#E9D39E"],
  convert: ["#E0EFF2", "#C9E3E8", "#B1D5DD"],
  held: ["#F6EDD8", "#F1E2BF", "#E9D39E"],
  risk: ["#F8ECD2", "#F3DDB0", "#ECCB88"],
  error: ["#E3E8F7", "#CDD6F0", "#B7C4E8"],
  plus: ["#3A3A3F", "#1F1F23", "#111114"],
  wrapped: ["#17171A", "#0E0E10", "#060607"],
};

export interface StatusCardProps {
  /** One line; the card does not wrap it. */
  title: string;
  /** One line; the card does not wrap it. */
  subtitle: string;
  art: StatusArt;
  /** Lays the card out itself, in place of the words and art. */
  custom?: {
    face: React.ReactNode;
    /** Buttons at the card's right edge, with a press of their own. */
    controls?: (ignorePress: () => boolean) => React.ReactNode;
  };
  onPress?: () => void;
}

/**
 * A banner's words and art, without its wash. The carousel keeps every wash in
 * one card and fades these over them, so the two have to come apart.
 */
export function StatusCardFace({
  title,
  subtitle,
  art,
}: Omit<StatusCardProps, "onPress" | "custom">) {
  const dark = DARK.has(art);
  return (
    <View className="flex-1 flex-row items-center pl-5 pr-4">
      <View className="flex-1 pr-2">
        <Typography
          weight="500"
          className={cn(
            "text-[18px] leading-[23px] tracking-[-0.2px]",
            dark ? "text-white" : "text-[#0E0F0C]"
          )}
          numberOfLines={1}
        >
          {title}
        </Typography>
        <Typography
          weight="500"
          className={cn(
            "mt-0.5 text-[13px] leading-[17px]",
            dark ? "text-white/65" : "text-[#0E0F0C]/65"
          )}
          numberOfLines={1}
        >
          {subtitle}
        </Typography>
      </View>
      {art === "plus" ? (
        <View
          className="items-center justify-center"
          style={{ width: ART_WIDTH, height: STATUS_CARD_HEIGHT }}
        >
          <View className="-rotate-12">
            <PlusCard width={64} />
          </View>
        </View>
      ) : art === "wrapped" ? (
        <View
          className="items-center justify-center"
          style={{ width: ART_WIDTH, height: STATUS_CARD_HEIGHT }}
        >
          {SNOW.map(([left, top, size], index) => (
            <View
              key={index}
              className="absolute rounded-full bg-white/50"
              style={{ left, top, width: size, height: size }}
            />
          ))}
          <PryddTree
            width={46}
            color="#FFFFFF"
            star={FESTIVE[1]}
            lights={FESTIVE}
          />
        </View>
      ) : art === "name" ||
        art === "invite" ||
        art === "convert" ||
        art === "risk" ||
        art === "error" ? (
        <Illustration name={art} size={ART_WIDTH} />
      ) : art === "held" ? (
        <Illustration name="verify" size={ART_WIDTH} />
      ) : (
        <StatusIllustration scene={art} width={ART_WIDTH} />
      )}
    </View>
  );
}

/** A soft diagonal wash with a bloom of light behind the art. */
export function Wash({ scene }: { scene: StatusArt }) {
  const [light, mid, deep] = WASH[scene];
  const id = `wash-${scene}`;
  return (
    <View className="absolute inset-0">
      <Svg
        width="100%"
        height="100%"
        preserveAspectRatio="none"
        viewBox="0 0 100 100"
      >
        <Defs>
          <LinearGradient id={id} x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={light} />
            <Stop offset="0.55" stopColor={mid} />
            <Stop offset="1" stopColor={deep} />
          </LinearGradient>
          <RadialGradient id={`${id}-bloom`} cx="0.5" cy="0.5" r="0.5">
            <Stop
              offset="0"
              stopColor="#FFFFFF"
              stopOpacity={DARK.has(scene) ? 0.16 : 0.75}
            />
            <Stop offset="1" stopColor="#FFFFFF" stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect width="100" height="100" fill={`url(#${id})`} />
        <Ellipse cx="76" cy="38" rx="34" ry="70" fill={`url(#${id}-bloom)`} />
      </Svg>
    </View>
  );
}
