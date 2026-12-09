import React from "react";
import { AbsoluteFill } from "remotion";
import { logoSvg } from "./logo";
import { EndCard } from "./scenes/EndCard";

/** Social preview / Open Graph card: the end card, static. */
export const SocialCard: React.FC = () => <EndCard animate={false} compact />;

/** App icon / favicon raster from the same SVG markup as logo-icon.svg. */
export const Icon: React.FC<{ radius: number; scale: number }> = ({ radius, scale }) => (
  <AbsoluteFill style={{ background: "transparent" }}>
    <img src={`data:image/svg+xml;utf8,${encodeURIComponent(logoSvg("icon", { radius, scale }))}`} style={{ width: "100%", height: "100%" }} />
  </AbsoluteFill>
);

/** Transparent gradient mark (logo.png). */
export const Mark: React.FC = () => (
  <AbsoluteFill>
    <img src={`data:image/svg+xml;utf8,${encodeURIComponent(logoSvg("gradient"))}`} style={{ width: "100%", height: "100%" }} />
  </AbsoluteFill>
);
