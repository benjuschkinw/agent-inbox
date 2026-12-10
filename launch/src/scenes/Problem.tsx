import React from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { C, mono } from "../theme";
import { Backdrop, GradientText, Headline, Pulse, ease, setupColor, useLayout } from "../ui";

const PANES: { agent: string; task: string; log: string[]; ask: string }[] = [
  { agent: "claude-code", task: "api-refactor", log: ["✓ 38 files changed", "✓ typecheck passed"], ask: "Delete the old /v1 routes?" },
  { agent: "codex", task: "flaky-tests", log: ["✓ 680 tests, 1 flaky", "✓ PR #214 is green"], ask: "Merge PR #214?" },
  { agent: "chatgpt", task: "research", log: ["✓ 12 sources read", "✓ summary drafted"], ask: "Include last year's data?" },
  { agent: "chatgpt", task: "dots", log: ["✓ 9 threads triaged", "✓ reply drafted"], ask: "Send the reply to the team?" },
  { agent: "chatgpt", task: "scheduled · Mon 07:00", log: ["✓ sales data pulled", "✓ digest drafted"], ask: "Which region to compare?" },
  { agent: "any MCP client", task: "deploy-script", log: ["✓ build 1.4.2", "✓ canary healthy"], ask: "Roll out to all regions?" },
];

const grid = (vertical: boolean) => ({ cols: vertical ? 2 : 3, paneW: vertical ? 454 : 520, paneH: vertical ? 300 : 250, gap: 28, font: 21, top: vertical ? 230 : 150 });

/** Centres of the panes' amber waiting dots: the reveal flies them into the tray. */
export const waitingDots = (vertical: boolean, margin: number) => {
  const { cols, paneW, paneH, gap, font, top } = grid(vertical);
  const line = font * 1.6;
  return PANES.map((_, i) => ({
    x: margin + (i % cols) * (paneW + gap) + 24 + font * 0.3,
    y: top + Math.floor(i / cols) * (paneH + gap) + 18 + line * 1.2 + 10 + line * 3 + line / 2,
    r: font * 0.3,
  }));
};

/** 3–6.5 s: every agent stuck on "waiting for input" while the night goes by. */
export const Problem: React.FC = () => {
  const f = useCurrentFrame();
  const { vertical, margin } = useLayout();
  const { cols, paneW, paneH, gap, font, top } = grid(vertical);
  const gridW = cols * paneW + (cols - 1) * gap;
  const minutes = 47 + Math.floor(f / 30); // the clock runs fast: a night in five seconds
  const clock = `3:${String(minutes % 60).padStart(2, "0")} AM`;
  const dimAll = ease(f, 150, 210, [1, 0.45]);
  return (
    <AbsoluteFill>
      <Backdrop />
      <div style={{ position: "absolute", top: vertical ? 120 : 64, right: margin, fontFamily: mono, fontSize: 30, color: C.muted, opacity: ease(f, 10, 40) }}>
        ◷ {clock}
      </div>
      <div
        style={{
          position: "absolute",
          left: margin,
          top,
          width: gridW,
          display: "flex",
          flexWrap: "wrap",
          gap,
          opacity: dimAll,
        }}
      >
        {PANES.map((p, i) => {
          const at = 6 + i * 7;
          const wait = 40 + i * 9;
          const pulse = 0.45 + 0.55 * Math.abs(Math.sin((f - wait) / 22));
          return (
            <div
              key={i}
              style={{
                width: paneW,
                height: paneH,
                borderRadius: 18,
                background: C.panel,
                boxShadow: "0 0 0 1.5px rgba(255,255,255,.06)",
                fontFamily: mono,
                fontSize: font,
                lineHeight: 1.6,
                padding: "18px 24px",
                boxSizing: "border-box",
                opacity: ease(f, at, at + 20),
                transform: `translateY(${ease(f, at, at + 30, [16, 0])}px)`,
                whiteSpace: "nowrap",
                overflow: "hidden",
              }}
            >
              <div style={{ color: C.muted, marginBottom: 10, fontSize: font * 1.2 }}>
                <span style={{ color: C.fg, fontWeight: 600 }}>{p.agent}</span> <span style={{ color: C.muted }}>· {p.task}</span>
              </div>
              {p.log.map((l, j) => (
                <div key={j} style={{ color: l.startsWith("✗") ? C.orange : C.dim }}>{l}</div>
              ))}
              <div style={{ color: C.fg, opacity: ease(f, wait - 10, wait) }}>? {p.ask}</div>
              <div style={{ color: C.orange, opacity: f >= wait ? 1 : 0, display: "flex", alignItems: "center", gap: font * 0.55 }}>
                <span style={{ position: "relative", width: font * 0.6, height: font * 0.6, borderRadius: "50%", background: C.accent, opacity: pulse, flex: "none" }}>
                  <Pulse at={wait} size={font * 0.6} every={72} />
                </span>
                waiting for input
              </div>
            </div>
          );
        })}
      </div>
      <div
        style={{
          position: "absolute",
          left: margin,
          right: margin,
          bottom: vertical ? 300 : 120,
        }}
      >
        <Headline size={vertical ? 76 : 72} style={{ color: setupColor, opacity: ease(f, 60, 90), transform: `translateY(${ease(f, 60, 100, [20, 0])}px)` }}>
          Your agents work all night.
        </Headline>
        <Headline size={vertical ? 76 : 72} style={{ opacity: ease(f, 150, 180), transform: `translateY(${ease(f, 150, 190, [20, 0])}px)` }}>
          <GradientText>Then they wait for you.</GradientText>
        </Headline>
      </div>
    </AbsoluteFill>
  );
};
