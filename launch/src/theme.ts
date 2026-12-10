import { Easing, getInputProps } from "remotion";
import { loadFont as loadInter } from "@remotion/google-fonts/Inter";
import { loadFont as loadInterTight } from "@remotion/google-fonts/InterTight";
import { loadFont as loadGeist } from "@remotion/google-fonts/Geist";
import { loadFont as loadGeistMono } from "@remotion/google-fonts/GeistMono";
import { loadFont as loadMono } from "@remotion/google-fonts/JetBrainsMono";
import { ACTIVE_BRAND, BRANDS, type BrandId } from "./brands";

// All fonts: SIL Open Font License 1.1. Brand tokens live in brands.ts (plain data, also read by render.mjs).
const opts = { subsets: ["latin"] as ["latin"] };
const F = {
  inter: loadInter("normal", { weights: ["400", "500", "600", "700"], ...opts }).fontFamily,
  interTight: loadInterTight("normal", { weights: ["500", "600", "700"], ...opts }).fontFamily,
  geist: loadGeist("normal", { weights: ["400", "500", "600", "700"], ...opts }).fontFamily,
  geistMono: loadGeistMono("normal", { weights: ["400", "500", "600"], ...opts }).fontFamily,
  jetbrains: loadMono("normal", { weights: ["400", "500"], ...opts }).fontFamily,
};


const requested = (getInputProps() as { brand?: BrandId }).brand;
export const B = BRANDS[requested && requested in BRANDS ? requested : ACTIVE_BRAND];

export const sans = F[B.sans];
export const text = F[B.text];
export const mono = F[B.mono];

/** Colour roles used by the scenes. `from`/`to` collapse to the flat accent in brands without a gradient. */
export const C = {
  bg: B.bg,
  panel: B.panel,
  fg: B.fg,
  muted: B.muted,
  dim: B.dim,
  line: B.line,
  accent: B.accent,
  from: B.gradient?.[0] ?? B.accent,
  to: B.gradient?.[1] ?? B.accent,
  // Status colours: the classic look keeps its neon pair; the new brands use one calm green and the accent.
  green: B.glow ? "#4ade80" : "#8cc084",
  orange: B.glow ? "#ffa366" : B.accent,
};
export const GRAD = B.gradient ? `linear-gradient(100deg, ${B.gradient[0]}, ${B.gradient[1]})` : B.accent;
export const EASE = Easing.bezier(0.16, 1, 0.3, 1);
export const FPS = 60;

/** Shared left margin (px at a 1080 px short side): every scene aligns text to it. */
export const MARGIN = { landscape: 140, portrait: 72 };
