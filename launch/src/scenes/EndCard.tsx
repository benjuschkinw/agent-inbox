import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { C, mono } from "../theme";
import { Backdrop, Glow, GradientText, Headline, Lockup, ease, rise, setupColor, useLayout } from "../ui";

export const URL_TEXT = "github.com/benjuschkinw/agent-inbox";
export const CLIENTS = "Claude Code · Codex · ChatGPT & Dots · any MCP client";
/** The static demo (README "Try the demo"); shown on the film's end card only, the social stills stay as they are. */
export const DEMO_TEXT = "benjuschkinw.github.io/agent-inbox";

/** The closing card; also used for the social stills (animate={false}). */
export const EndCard: React.FC<{ animate?: boolean; compact?: boolean }> = ({ animate = true, compact = false }) => {
  const frame = useCurrentFrame();
  const f = animate ? frame : 1000;
  const { fps } = useVideoConfig();
  const { vertical } = useLayout();
  const a = rise(f, fps, 0, 40);
  const b = rise(f, fps, 22, 40);
  const size = compact ? 76 : vertical ? 96 : 104;
  const { margin } = useLayout();
  const pad = compact ? 96 : margin;
  return (
    <AbsoluteFill>
      <Backdrop />
      <Glow size={compact ? 800 : 1100} y="40%" opacity={0.7} />
      <AbsoluteFill style={{ justifyContent: "center", padding: `0 ${pad}px`, gap: compact ? 34 : 52 }}>
        <div style={{ opacity: a }}>
          <Lockup size={compact ? 64 : vertical ? 84 : 88} land={animate ? frame - 30 : undefined} />
        </div>
        <div>
          <Headline size={size} style={{ color: setupColor, opacity: a, transform: `translateY(${(1 - a) * 20}px)` }}>Your agents ask.</Headline>
          <Headline size={size} style={{ opacity: b, transform: `translateY(${(1 - b) * 20}px)` }}>
            <GradientText>{vertical && !compact ? <>You answer<br />from your phone.</> : "You answer from your phone."}</GradientText>
          </Headline>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: compact ? 10 : 16, opacity: animate ? ease(frame, 60, 90) : 1 }}>
          <div style={{ fontFamily: mono, fontSize: compact ? 24 : vertical ? 30 : 32, color: C.muted }}>{vertical && !compact ? <>{CLIENTS.slice(0, CLIENTS.indexOf(" · ChatGPT"))}<br />{CLIENTS.slice(CLIENTS.indexOf("ChatGPT"))}</> : CLIENTS}</div>
          <div style={{ fontFamily: mono, fontSize: compact ? 28 : vertical ? 34 : 38, color: C.fg }}>{URL_TEXT}</div>
          {!compact && animate && (
            <div style={{ fontFamily: mono, fontSize: vertical ? 30 : 32, color: C.muted, opacity: ease(frame, 100, 130), marginTop: vertical ? 10 : 14 }}>
              Try the demo <span style={{ color: C.fg }}>{DEMO_TEXT}</span>
            </div>
          )}
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
