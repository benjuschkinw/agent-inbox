import React from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { C, mono } from "../theme";
import { Backdrop, GradientText, Headline, Pulse, ease, setupColor, useLayout } from "../ui";

const PANES: { agent: string; task: string; log: string[]; ask: string }[] = [
  { agent: "claude-code", task: "api-refactor", log: ["✓ 38 files changed", "✓ typecheck passed"], ask: "Delete the old /v1 routes?" },
  { agent: "codex", task: "flaky-tests", log: ["✓ 680 tests, 1 flaky", "✓ PR #214 is green"], ask: "Merge PR #214?" },
  { agent: "chatgpt", task: "research", log: ["✓ 12 sources read", "✓ summary drafted"], ask: "Which region to compare?" },
  { agent: "claude-code", task: "migrations", log: ["✓ dry run ok", "✓ backup taken"], ask: "Apply to production?" },
  { agent: "codex", task: "release", log: ["✓ changelog written", "✓ tag v0.4.0 ready"], ask: "Publish the release?" },
  { agent: "claude-code", task: "deps", log: ["✓ 23 updates", "✗ 1 major bump"], ask: "Take the major version?" },
];

/** 3–8 s: every agent stuck on "waiting for input…" while the night goes by. */
export const Problem: React.FC = () => {
  const f = useCurrentFrame();
  const { vertical, margin } = useLayout();
  const cols = vertical ? 2 : 3;
  const paneW = vertical ? 454 : 520;
  const paneH = vertical ? 300 : 250;
  const gap = 28;
  const font = vertical ? 21 : 21;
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
          top: vertical ? 230 : 150,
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
              <div style={{ color: C.muted, marginBottom: 10 }}>
                {p.agent} <span style={{ color: C.dim }}>· {p.task}</span>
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
