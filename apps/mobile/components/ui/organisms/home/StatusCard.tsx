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
import { cn } from "@/utils/cn";

/** The illustration's own proportions, 240 by 160. */
const ART_WIDTH = 88;
export const STATUS_CARD_HEIGHT = 80;

/** Each scene's wash, light to deep, so pages read apart as they swipe past. */
type StatusArt = StatusScene | "name" | "invite" | "convert" | "plus";

/** Plus is the one dark banner, in the black it wears everywhere else. */
const DARK: ReadonlySet<StatusArt> = new Set(["plus"]);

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
  plus: ["#3A3A3F", "#1F1F23", "#111114"],
};

export interface StatusCardProps {
  /** One line; the card does not wrap it. */
  title: string;
  /** One line; the card does not wrap it. */
  subtitle: string;
  art: StatusArt;
  /** Takes the art's place, and can hold controls of its own. */
  aside?: (ignorePress: () => boolean) => React.ReactNode;
  /** A small mark ahead of the title, such as a token's logo. */
  mark?: React.ReactNode;
  onPress?: () => void;
}

/** Room for an aside: a control, a countdown, and the card's own margin. */
const ASIDE_WIDTH = 154;

/**
 * A banner's words and art, without its wash. The carousel keeps every wash in
 * one card and fades these over them, so the two have to come apart.
 */
export function StatusCardFace({
  title,
  subtitle,
  art,
  aside,
  mark,
}: Omit<StatusCardProps, "onPress">) {
  const dark = DARK.has(art);
  return (
    <View className="flex-1 flex-row items-center pl-5 pr-4">
      {mark ? <View className="pr-3">{mark}</View> : null}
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
      {aside ? (
        <View style={{ width: ASIDE_WIDTH - 16 }} />
      ) : art === "plus" ? (
        <View
          className="items-center justify-center"
          style={{ width: ART_WIDTH, height: STATUS_CARD_HEIGHT }}
        >
          <View className="-rotate-12">
            <PlusCard width={64} />
          </View>
        </View>
      ) : art === "name" || art === "invite" || art === "convert" ? (
        <Illustration name={art} size={ART_WIDTH} />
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
