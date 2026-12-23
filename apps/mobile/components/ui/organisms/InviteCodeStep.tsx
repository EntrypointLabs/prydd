import React, { useEffect, useState } from "react";
import { TextInput, View } from "react-native";
import Animated, {
  Easing,
  FadeInDown,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
  ZoomIn,
} from "react-native-reanimated";
import * as Clipboard from "expo-clipboard";
import { useQuery } from "@tanstack/react-query";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { Illustration } from "@/components/ui/feature/Illustration";
import { AUTH_CTA, AUTH_CTA_LABEL } from "@/constants/Colors";
import { apiClient, apiErrorMessage } from "@/utils/apiClient";
import { cn } from "@/utils/cn";
import { clearPendingReferral, pendingReferral } from "@/utils/referrals";
import { withSystemPrompt } from "@/utils/systemPrompt";

const CODE_CHARS = /[^A-Z0-9]/g;
const ART_SIZE = 216;

/**
 * The last step of sign-up: a friend's invite code, or a skip. Asked here,
 * while the Consumer is still in the flow, rather than over Home afterwards
 * where it reads as a glitch. A code that arrived by link is already filled in.
 */
export function InviteCodeStep({ onDone }: { onDone: () => void }) {
  const [typed, setCode] = useState<string | null>(null);
  const pending = useQuery({
    queryKey: ["referrals", "pending"],
    queryFn: pendingReferral,
    gcTime: 0,
  });
  const code = typed ?? pending.data ?? "";
  const [error, setError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState(false);
  const reduceMotion = useReducedMotion();
  const float = useSharedValue(0);

  useEffect(() => {
    if (reduceMotion) return;
    float.set(
      withRepeat(
        withSequence(
          withTiming(1, { duration: 2200, easing: Easing.inOut(Easing.sin) }),
          withTiming(0, { duration: 2200, easing: Easing.inOut(Easing.sin) })
        ),
        -1
      )
    );
  }, [float, reduceMotion]);

  const floatStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: -8 * float.get() },
      { rotate: `${-3 + 4 * float.get()}deg` },
    ],
  }));

  const finish = () => {
    void clearPendingReferral();
    onDone();
  };

  const claim = async () => {
    setClaiming(true);
    setError(null);
    try {
      await apiClient.claimReferral(code);
      finish();
    } catch (err) {
      setError(apiErrorMessage(err) ?? "Couldn't add that code. Try again.");
    } finally {
      setClaiming(false);
    }
  };

  const paste = async () => {
    const text = await withSystemPrompt(() => Clipboard.getStringAsync());
    if (!text) return;
    const fromLink = /\/r\/([A-Za-z0-9]{4,16})/.exec(text)?.[1];
    setCode(
      (fromLink ?? text).toUpperCase().replace(CODE_CHARS, "").slice(0, 16)
    );
    setError(null);
  };

  const valid = code.length >= 4;
  const blocked = claiming || !valid;

  return (
    <View className="flex-1 justify-end">
      <Animated.View
        entering={reduceMotion ? undefined : ZoomIn.springify().damping(14)}
        className="flex-1 items-center justify-center"
      >
        <Animated.View style={floatStyle}>
          <Illustration name="invite" size={ART_SIZE} />
        </Animated.View>
      </Animated.View>

      <Animated.View
        entering={
          reduceMotion ? undefined : FadeInDown.delay(120).duration(420)
        }
      >
        <Typography weight="600" className="mb-3 text-3xl text-white">
          Did a friend invite you?
        </Typography>
        <Typography
          weight="400"
          className="mb-8 text-base leading-6 text-white/50"
        >
          Add their code and they climb the Prydd leaderboard.
        </Typography>

        <View
          className={cn(
            "h-14 flex-row items-center rounded-full border bg-white/[0.07] pl-6 pr-2",
            error ? "border-red-400/70" : "border-white/10"
          )}
        >
          <TextInput
            value={code}
            onChangeText={(text) => {
              setCode(text.toUpperCase().replace(CODE_CHARS, ""));
              setError(null);
            }}
            autoCapitalize="characters"
            autoCorrect={false}
            autoComplete="off"
            maxLength={16}
            placeholder="Invite code"
            placeholderTextColor="rgba(255,255,255,0.3)"
            accessibilityLabel="Friend's invite code"
            editable={!claiming}
            returnKeyType="done"
            onSubmitEditing={() => valid && void claim()}
            className={cn(
              "flex-1 text-white",
              code ? "text-xl tracking-[3px]" : "text-base"
            )}
          />
          {code ? null : (
            <HapticPressable
              accessibilityRole="button"
              onPress={() => void paste()}
              className="h-10 items-center justify-center rounded-full bg-white/10 px-4"
            >
              <Typography weight="600" className="text-sm text-white">
                Paste
              </Typography>
            </HapticPressable>
          )}
        </View>

        {error ? (
          <Typography weight="400" className="mt-2 text-sm text-red-400">
            {error}
          </Typography>
        ) : null}

        <View className="mt-6 flex-row gap-3">
          <HapticPressable
            onPress={finish}
            disabled={claiming}
            accessibilityRole="button"
            className="h-14 flex-1 items-center justify-center rounded-full border border-white/20 bg-white/20"
          >
            <Typography weight="600" className="text-lg text-white">
              Skip
            </Typography>
          </HapticPressable>
          <HapticPressable
            onPress={() => void claim()}
            disabled={blocked}
            accessibilityRole="button"
            className={cn(
              "h-14 flex-1 items-center justify-center rounded-full",
              blocked && "opacity-40"
            )}
            // DYNAMIC-COLOR (sign-in colour from Colors.ts)
            style={{ backgroundColor: AUTH_CTA }}
          >
            <Typography
              weight="600"
              className="text-lg"
              // DYNAMIC-COLOR (sign-in colour from Colors.ts)
              style={{ color: AUTH_CTA_LABEL }}
            >
              {claiming ? "Adding…" : "Continue"}
            </Typography>
          </HapticPressable>
        </View>
      </Animated.View>
    </View>
  );
}
