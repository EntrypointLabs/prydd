import { cn } from "@/utils/cn";
import React from "react";
import { Text, TextProps } from "react-native";

type FontWeight = "300" | "400" | "500" | "600" | "700" | "800" | "900";

type Variant =
  | "h1"
  | "h2"
  | "h3"
  | "h4"
  | "h5"
  | "title1"
  | "title2"
  | "body"
  | "caption";

export type TypographyProps = TextProps & {
  weight?: FontWeight;
  variant?: Variant;
  children?: React.ReactNode;
};

const fontFamilyMap: Record<FontWeight, string> = {
  "300": "Inter_300Light",
  "400": "Inter_400Regular",
  "500": "Inter_500Medium",
  "600": "Inter_600SemiBold",
  "700": "Inter_700Bold",
  "800": "Inter_800ExtraBold",
  "900": "Inter_900Black",
};

const variantMap: Record<Variant, string> = {
  h1: "text-[48px]",
  h2: "text-[40px]",
  h3: "text-[33px]",
  h4: "text-[28px]",
  h5: "text-[23px]",
  title1: "text-[19px]",
  title2: "text-[16px]",
  body: "text-[13px]",
  caption: "text-[11px]",
};

export function Typography({
  children,
  weight = "400",
  variant = "body",
  style,
  className,
  ...props
}: TypographyProps) {
  const fontFamily = fontFamilyMap[weight] ?? fontFamilyMap["400"];

  return (
    <Text
      className={cn(
        "text-foreground",
        variantMap[variant],
        "leading-[140%]",
        className
      )}
      // NO-CLASSNAME (the weight prop picks the face)
      style={[{ fontFamily }, style]}
      {...props}
    >
      {children}
    </Text>
  );
}
