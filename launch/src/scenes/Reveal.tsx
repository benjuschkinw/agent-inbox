import React from "react";
import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { B, C, sans } from "../theme";
import { Backdrop, Glow, Headline, Logo, ease, rise, useLayout } from "../ui";
import { waitingDots } from "./Problem";

/** The card's centre in the mark's 24-unit grid. */
const CARD = { x: 12, y: 9.6 };
export const ARRIVE = 58;

/**
 * 6.5–9.5 s: the grid falls away and only the agents' amber signals remain. They fly into one tray and become its
 * card; the wordmark and the line settle underneath.
 */
export const Reveal: React.FC = () => {
  const f = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const { vertical, margin } = useLayout();
  const mark = vertical ? 270 : 230;
  const top = vertical ? height * 0.3 : height * 0.17;
  const left = width / 2 - mark / 2;
  const target = { x: left + (CARD.x / 24) * mark, y: top + (CARD.y / 24) * mark };
  const dots = waitingDots(vertical, margin);
  const word = rise(f, fps, ARRIVE + 8, 34);
  const line = rise(f, fps, ARRIVE + 28, 34);
  return (
    <AbsoluteFill>
      <Backdrop />
      <Glow size={vertical ? 900 : 1000} y={vertical ? "36%" : "30%"} opacity={ease(f, ARRIVE - 10, ARRIVE + 40) * 0.9} />
      <div style={{ position: "absolute", left, top }}>
        <Logo size={mark} draw={ease(f, 8, 44)} land={f - ARRIVE} arrive />
      </div>
      {dots.map((d, i) => {
        const start = 4 + i * 3;
        const end = ARRIVE - 2;
        const t = interpolate(f, [start, end], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.inOut(Easing.cubic) });
        if (t >= 1) return null;
        // a gentle arc: the control point sits above the straight line, so the signals lift and fall into the tray
        const cx = (d.x + target.x) / 2;
        const cy = Math.min(d.y, target.y) - (vertical ? 260 : 180);
        const x = (1 - t) ** 2 * d.x + 2 * (1 - t) * t * cx + t ** 2 * target.x;
        const y = (1 - t) ** 2 * d.y + 2 * (1 - t) * t * cy + t ** 2 * target.y;
        const r = d.r * interpolate(t, [0, 0.5, 1], [1, 1.6, 1.1]);
        return <div key={i} style={{ position: "absolute", left: x - r, top: y - r, width: r * 2, height: r * 2, borderRadius: "50%", background: C.accent, opacity: interpolate(f, [0, 10], [0.55, 1], { extrapolateRight: "clamp" }) }} />;
      })}
      <div style={{ position: "absolute", left: 0, right: 0, top: top + mark + mark * 0.16, display: "flex", flexDirection: "column", alignItems: "center", gap: mark * 0.22 }}>
        <div style={{ fontFamily: sans, fontWeight: B.wordmarkWeight, fontSize: mark * 0.4, letterSpacing: B.wordmarkTracking, color: C.fg, lineHeight: 1.1, opacity: word, transform: `translateY(${(1 - word) * 16}px)` }}>
          {B.wordmark}
        </div>
        <Headline size={vertical ? 76 : 72} style={{ textAlign: "center", opacity: line, transform: `translateY(${(1 - line) * 16}px)` }}>
          One inbox for every agent.
        </Headline>
      </div>
    </AbsoluteFill>
  );
};
