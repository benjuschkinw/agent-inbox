import type { MarkId } from "./logo";

export type FontKey = "inter" | "interTight" | "geist" | "geistMono" | "jetbrains";

/**
 * Brand tokens. Everything that renders (video, GIF, social/OG, icons, logo files) reads the active brand
 * from here. Pick a brand per render with inputProps `{ brand: "signal" }`; ACTIVE_BRAND is the default.
 */
export type BrandId = "classic" | "signal" | "post" | "mono";

export interface Brand {
  id: BrandId;
  label: string;
  mark: MarkId;
  light: boolean;
  bg: string;
  panel: string;
  fg: string;
  muted: string;
  dim: string;
  line: string;
  grid: string; // backdrop dot grid
  accent: string;
  gradient?: [string, string]; // classic only
  glow: boolean;
  sans: FontKey; // headlines and wordmark
  text: FontKey; // body
  mono: FontKey;
  wordmark: string;
  wordmarkTracking: string;
  wordmarkWeight: number;
  headlineTracking: string;
  /** Two-line claims: "gradient"/"highlight" mark the payoff line; "bright" sets up quietly (muted) and lands the payoff in full colour. */
  emphasis: "gradient" | "bright" | "highlight";
  icon: { bg: string; fg: string; accent: string };
  iconLight?: { bg: string; fg: string; accent: string }; // alternate tile for light contexts
}

export const BRANDS: Record<BrandId, Brand> = {
  classic: {
    id: "classic",
    label: "Classic (launch, PR #8)",
    mark: "classic",
    light: false,
    bg: "#07080b",
    panel: "#0d0f14",
    fg: "#f4f5f8",
    muted: "#8b909c",
    dim: "#555a66",
    line: "rgba(255,255,255,.08)",
    grid: "rgba(255,255,255,.055)",
    accent: "#5b6cff",
    gradient: ["#5b6cff", "#b18cff"],
    glow: true,
    sans: "inter",
    text: "inter",
    mono: "jetbrains",
    wordmark: "Agent Inbox",
    wordmarkTracking: "-0.03em",
    wordmarkWeight: 600,
    headlineTracking: "-0.035em",
    emphasis: "gradient",
    icon: { bg: "#0b0d14", fg: "#f4f5f8", accent: "#5b6cff" },
  },
  signal: {
    id: "signal",
    label: "1 · Signal",
    mark: "signal",
    light: false,
    bg: "#0d0d0c",
    panel: "#161614",
    fg: "#f2efe8",
    muted: "#9d988e", // 6.8:1 on bg
    dim: "#57544e",
    line: "rgba(242,239,232,.09)",
    grid: "rgba(242,239,232,.05)",
    accent: "#ff9f0a", // signal amber: a notification that needs you
    glow: false,
    sans: "interTight",
    text: "inter",
    mono: "geistMono",
    wordmark: "Agent Inbox",
    wordmarkTracking: "-0.01em",
    wordmarkWeight: 600,
    headlineTracking: "-0.012em",
    emphasis: "bright",
    icon: { bg: "#0d0d0c", fg: "#f2efe8", accent: "#ff9f0a" },
    iconLight: { bg: "#f2efe8", fg: "#0d0d0c", accent: "#e88600" },
  },
  post: {
    id: "post",
    label: "2 · Post",
    mark: "post",
    light: true,
    bg: "#f3efe6", // paper
    panel: "#e9e3d6",
    fg: "#161512", // ink
    muted: "#6e695f",
    dim: "#a39d90",
    line: "rgba(22,21,18,.12)",
    grid: "rgba(22,21,18,.07)",
    accent: "#f2b705", // postal yellow
    glow: false,
    sans: "geist",
    text: "geist",
    mono: "geistMono",
    wordmark: "Agent Inbox",
    wordmarkTracking: "-0.035em",
    wordmarkWeight: 600,
    headlineTracking: "-0.04em",
    emphasis: "highlight",
    icon: { bg: "#f2b705", fg: "#161512", accent: "#161512" },
    iconLight: { bg: "#161512", fg: "#f3efe6", accent: "#f2b705" },
  },
  mono: {
    id: "mono",
    label: "3 · Mono",
    mark: "mono",
    light: false,
    bg: "#000000",
    panel: "#111111",
    fg: "#ffffff",
    muted: "#8a8a8a",
    dim: "#4d4d4d",
    line: "rgba(255,255,255,.1)",
    grid: "rgba(255,255,255,.06)",
    accent: "#ff4d2e", // the only colour: the dot
    glow: false,
    sans: "geistMono",
    text: "geist",
    mono: "geistMono",
    wordmark: "agent inbox",
    wordmarkTracking: "-0.04em",
    wordmarkWeight: 500,
    headlineTracking: "-0.045em",
    emphasis: "bright",
    icon: { bg: "#000000", fg: "#ffffff", accent: "#ff4d2e" },
    iconLight: { bg: "#ffffff", fg: "#000000", accent: "#ff4d2e" },
  },
};

export const ACTIVE_BRAND: BrandId = "signal";
