import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { B, C, mono, sans } from "../theme";
import { Backdrop, Glow, Logo, ease, rise, useLayout } from "../ui";

/** 8–11 s: the mark draws itself, the wordmark slides in beside it, the line underneath settles last. */
export const Reveal: React.FC = () => {
  const f = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { vertical } = useLayout();
  const word = rise(f, fps, 44, 40);
  const mark = vertical ? 150 : 170;
  return (
    <AbsoluteFill>
      <Backdrop />
      <Glow size={vertical ? 900 : 1000} y="44%" opacity={ease(f, 0, 70) * 0.9} />
      <AbsoluteFill style={{ alignItems: "center", justifyContent: "center" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: mark * 0.34 }}>
          <div style={{ display: "flex", alignItems: "center", gap: mark * 0.3 }}>
            <Logo size={mark} draw={ease(f, 4, 64)} blinkFrame={f} />
            <div style={{ overflow: "hidden" }}>
              <div style={{ fontFamily: sans, fontWeight: B.wordmarkWeight, fontSize: mark * 0.56, letterSpacing: B.wordmarkTracking, color: C.fg, lineHeight: 1.1, opacity: word, transform: `translateX(${(1 - word) * -40}px)` }}>
                {B.wordmark}
              </div>
            </div>
          </div>
          <div style={{ fontFamily: mono, fontSize: vertical ? 30 : 28, color: C.muted, opacity: ease(f, 80, 110) }}>human-in-the-loop for AI agents</div>
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
