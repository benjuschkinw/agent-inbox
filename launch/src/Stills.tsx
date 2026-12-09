import React from "react";
import { AbsoluteFill } from "remotion";
import { iconSvg, logoSvg } from "./logo";
import { EndCard } from "./scenes/EndCard";
import { B } from "./theme";
import { Lockup } from "./ui";

const svgImg = (svg: string) => (
  <img src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`} style={{ width: "100%", height: "100%", display: "block" }} />
);

/** Social preview / Open Graph card: the end card, static. */
export const SocialCard: React.FC = () => <EndCard animate={false} compact />;

/** App icon / favicon tile from the same SVG markup as the icon files. */
export const Icon: React.FC<{ radius: number; content: number; small: boolean; light: boolean }> = ({ radius, content, small, light }) => {
  const tile = light && B.iconLight ? B.iconLight : B.icon;
  return <AbsoluteFill>{svgImg(iconSvg(B.mark, { ...tile, gradient: B.gradient }, { radius, content, small }))}</AbsoluteFill>;
};

/** Transparent mark. `flat` renders it in one colour (the mono test); `small` uses the favicon cut. */
export const Mark: React.FC<{ small: boolean; flat: string | null; onLight: boolean }> = ({ small, flat, onLight }) => {
  const fg = flat ?? (onLight ? (B.light ? B.fg : B.iconLight?.fg ?? "#111") : B.light ? B.bg : B.fg);
  const accent = flat ?? B.accent;
  return <AbsoluteFill>{svgImg(logoSvg(B.mark, { fg, accent, gradient: flat ? undefined : B.gradient }, { small }))}</AbsoluteFill>;
};

/** Wordmark lockup on the brand's own background or on the opposite one. */
export const LockupStill: React.FC<{ invert: boolean }> = ({ invert }) => {
  const bg = invert ? (B.light ? "#111111" : "#f4f2ed") : B.bg;
  const fg = invert ? (B.light ? "#f3efe6" : "#111111") : B.fg;
  return (
    <AbsoluteFill style={{ background: bg, alignItems: "center", justifyContent: "center" }}>
      <Lockup size={120} color={fg} />
    </AbsoluteFill>
  );
};
