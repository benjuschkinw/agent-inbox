import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { B, C, mono } from "../theme";
import { Backdrop, Glow, Headline, Logo, ease, rise, useLayout } from "../ui";

/** 8–11 s: the mark draws itself, glow blooms, wordmark rises. */
export const Reveal: React.FC = () => {
  const f = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { vertical } = useLayout();
  const word = rise(f, fps, 40, 50);
  return (
    <AbsoluteFill>
      <Backdrop />
      <Glow size={vertical ? 900 : 1000} y="44%" opacity={ease(f, 0, 70) * 0.9} />
      <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 36 }}>
        <div style={{ transform: `scale(${0.92 + 0.08 * ease(f, 0, 70)})` }}>
          <Logo size={vertical ? 230 : 210} draw={ease(f, 4, 70)} blinkFrame={f} />
        </div>
        <Headline size={vertical ? 120 : 112} style={{ opacity: word, transform: `translateY(${(1 - word) * 24}px)`, letterSpacing: B.wordmarkTracking, fontWeight: B.wordmarkWeight }}>
          {B.wordmark}
        </Headline>
        <div style={{ fontFamily: mono, fontSize: vertical ? 30 : 28, color: C.muted, opacity: ease(f, 80, 110) }}>
          human-in-the-loop for AI agents
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
