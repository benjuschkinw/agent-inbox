import { Easing } from "remotion";
import { loadFont as loadInter } from "@remotion/google-fonts/Inter";
import { loadFont as loadMono } from "@remotion/google-fonts/JetBrainsMono";
import { MARK } from "./logo";

// Inter and JetBrains Mono: SIL Open Font License 1.1.
export const sans = loadInter("normal", { weights: ["400", "500", "600", "700"], subsets: ["latin"] }).fontFamily;
export const mono = loadMono("normal", { weights: ["400", "500"], subsets: ["latin"] }).fontFamily;

export const C = {
  bg: "#07080b",
  panel: "#0d0f14",
  fg: "#f4f5f8",
  muted: "#8b909c",
  dim: "#555a66",
  line: "rgba(255,255,255,.08)",
  from: MARK.from,
  to: MARK.to,
  green: "#4ade80",
  orange: "#ffa366",
};
export const GRAD = `linear-gradient(100deg, ${C.from}, ${C.to})`;
export const EASE = Easing.bezier(0.16, 1, 0.3, 1);
export const FPS = 60;
