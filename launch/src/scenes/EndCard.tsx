import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { C, mono } from "../theme";
import { Backdrop, Glow, GradientText, Headline, Logo, ease, rise, useLayout } from "../ui";

export const URL_TEXT = "github.com/benjuschkinw/agent-inbox";

/** The closing card; also used for the social stills (animate={false}). */
export const EndCard: React.FC<{ animate?: boolean; compact?: boolean }> = ({ animate = true, compact = false }) => {
  const frame = useCurrentFrame();
  const f = animate ? frame : 1000;
  const { fps } = useVideoConfig();
  const { vertical } = useLayout();
  const a = rise(f, fps, 0, 40);
  const b = rise(f, fps, 22, 40);
  const size = compact ? 76 : vertical ? 96 : 104;
  return (
    <AbsoluteFill>
      <Backdrop />
      <Glow size={compact ? 800 : 1100} y="40%" opacity={0.7} />
      <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", flexDirection: "column", gap: compact ? 30 : 44, textAlign: "center" }}>
        <div style={{ opacity: a, display: "flex", alignItems: "center", gap: compact ? 18 : 24 }}>
          <Logo size={compact ? 76 : 96} blinkFrame={animate ? frame : 0} />
          <Headline size={compact ? 40 : 52} style={{ letterSpacing: "-0.03em" }}>Agent Inbox</Headline>
        </div>
        <div style={{ padding: "0 70px" }}>
          <Headline size={size} style={{ opacity: a, transform: `translateY(${(1 - a) * 20}px)` }}>Your agents ask.</Headline>
          <Headline size={size} style={{ opacity: b, transform: `translateY(${(1 - b) * 20}px)` }}>
            <GradientText>You answer from your phone.</GradientText>
          </Headline>
        </div>
        <div style={{ fontFamily: mono, fontSize: compact ? 28 : vertical ? 36 : 42, color: C.muted, opacity: animate ? ease(frame, 60, 90) : 1 }}>{URL_TEXT}</div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
