import type { StatusArt } from "@/components/ui/organisms/home/StatusCard";
import type { WrappedWorldKey } from "@/utils/wrapped";

/**
 * The colours of one page. Wrapped wears the app's own washes, the soft
 * gradients behind the Home banners, so a page looks like the rest of Prydd
 * and the illustration on it brings the strong colour.
 */
export interface World {
  /** The Home banner wash this page is set on, or none for plain paper. */
  scene: StatusArt | null;
  /** The wash as one flat colour, for the moment a page wipes over another. */
  bg: string;
  ink: string;
  /** Whether the status bar needs light text over it. */
  dark: boolean;
}

const INK = "#0E0F0C";
const light = (scene: StatusArt, bg: string): World => ({
  scene,
  bg,
  ink: INK,
  dark: false,
});

export const WORLDS: Record<WrappedWorldKey, World> = {
  night: { scene: "wrapped", bg: "#0E0E10", ink: "#FFFFFF", dark: true },
  paper: { scene: null, bg: "#FFFFFF", ink: INK, dark: false },
  butter: light("invite", "#F1E2BF"),
  teal: light("payment", "#C9E3E8"),
  peach: light("passkey", "#EED4C6"),
  lavender: light("clock", "#DCD1EE"),
  sand: light("name", "#EEDAC6"),
  rose: light("phone", "#EACCD3"),
  periwinkle: light("bank", "#CDD6F0"),
  slate: light("empty-account", "#D3DDE3"),
  sage: light("earn", "#CBE6D6"),
};

/** The ink at the strength of a second voice. */
export const soft = (world: World) => `${world.ink}A6`;

/** The colours of the app's illustrations, for the lights on the tree. */
export const FESTIVE = ["#F0452B", "#FFC933", "#14A6A0", "#E23D8A", "#FF9A1F"];
