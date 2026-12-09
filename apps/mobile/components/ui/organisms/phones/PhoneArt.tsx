import Svg, { Circle, Path, Rect } from "react-native-svg";

import { usePalette } from "@/hooks/usePalette";

/** Two phones with a link between them: the one that asks, the one that approves. */
export function TwoPhonesArt() {
  const p = usePalette();
  return (
    <Svg width={240} height={170} viewBox="0 0 240 170">
      <Rect
        x={18}
        y={20}
        width={78}
        height={140}
        rx={16}
        fill={p.muted}
        stroke={p.foreground}
        strokeWidth={2.5}
      />
      <Rect x={44} y={30} width={26} height={5} rx={2.5} fill={p.foreground} />
      <Circle
        cx={57}
        cy={92}
        r={17}
        fill="none"
        stroke={p.foreground}
        strokeWidth={2.5}
      />
      <Path
        d="M50 92l5 5 9-10"
        fill="none"
        stroke={p.foreground}
        strokeWidth={2.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Rect
        x={144}
        y={20}
        width={78}
        height={140}
        rx={16}
        fill={p.foreground}
      />
      <Rect x={170} y={30} width={26} height={5} rx={2.5} fill={p.fg(0.4)} />
      <Rect x={160} y={78} width={46} height={28} rx={8} fill={p.background} />
      <Path
        d="M104 72c10-14 26-14 34 0"
        fill="none"
        stroke={p.foreground}
        strokeWidth={2.5}
        strokeLinecap="round"
        strokeDasharray="2 7"
      />
      <Path
        d="M104 112c10 14 26 14 34 0"
        fill="none"
        stroke={p.foreground}
        strokeWidth={2.5}
        strokeLinecap="round"
        strokeDasharray="2 7"
      />
    </Svg>
  );
}

/** One phone, ticked. */
export function PhoneReadyArt() {
  const p = usePalette();
  return (
    <Svg width={140} height={140} viewBox="0 0 140 140">
      <Circle cx={70} cy={70} r={64} fill={p.muted} />
      <Rect x={48} y={28} width={44} height={84} rx={11} fill={p.foreground} />
      <Circle cx={70} cy={70} r={15} fill={p.background} />
      <Path
        d="M63 70l5 5 9-10"
        fill="none"
        stroke={p.foreground}
        strokeWidth={3}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
