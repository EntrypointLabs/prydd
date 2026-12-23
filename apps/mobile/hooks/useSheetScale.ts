import { useMemo } from "react";
import { useWindowDimensions, type TextStyle } from "react-native";

const REFERENCE_WIDTH = 440;
/** Inter's capitals stand taller than SF's, which the sheet was measured in. */
const INTER_TO_SF = 0.705 / 0.727;

const TEXT = {
  figure: { size: 28, leading: 34, tracking: -0.8 },
  title: { size: 17, leading: 20, tracking: -0.5 },
  action: { size: 16, leading: 19, tracking: -0.4 },
  body: { size: 14, leading: 17, tracking: -0.4 },
  note: { size: 13, leading: 16, tracking: -0.4 },
} as const;

/**
 * Sizes for the account details sheet, which keeps the proportions of a
 * reference measured on a 440pt-wide phone. `pt` takes a length from that
 * reference to the same share of this screen, and `text` does it for type.
 */
export function useSheetScale() {
  const { width } = useWindowDimensions();
  return useMemo(() => {
    const scale = Math.min(width / REFERENCE_WIDTH, 1);
    const pt = (length: number) => length * scale;
    const text = (kind: keyof typeof TEXT): TextStyle => {
      const { size, leading, tracking } = TEXT[kind];
      return {
        fontSize: pt(size * INTER_TO_SF),
        lineHeight: pt(leading),
        letterSpacing: pt(tracking),
      };
    };
    return { scale, pt, text };
  }, [width]);
}
