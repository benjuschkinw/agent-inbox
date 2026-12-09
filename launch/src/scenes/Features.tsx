import React from "react";
import { AbsoluteFill, Img, Sequence, staticFile, useCurrentFrame } from "remotion";
import { C, mono, sans } from "../theme";
import { Backdrop, Glow, Headline, ease, useLayout } from "../ui";

export const CUT = 96; // 1.6 s per feature

/** Running tab, cropped from the real UI screenshot (jobs only). */
const Running: React.FC<{ scale: number }> = ({ scale }) => {
  const f = useCurrentFrame();
  const w = 780 * scale;
  return (
    <div style={{ width: w, height: 1100 * scale, overflow: "hidden", borderRadius: 28 * scale, boxShadow: "0 0 0 1.5px rgba(255,255,255,.07)", background: "#000" }}>
      <Img src={staticFile("ui/running.png")} style={{ width: w, marginTop: -(690 + ease(f, 0, CUT, [0, 60])) * scale }} />
    </div>
  );
};

const Voice: React.FC<{ s: number }> = ({ s }) => {
  const f = useCurrentFrame();
  const bars = 28;
  const text = "Fix the test first, then merge.";
  const typed = Math.max(0, Math.min(text.length, Math.floor((f - 34) / 1.6)));
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 40 * s }}>
      <div style={{ display: "flex", gap: 10 * s, alignItems: "center", height: 180 * s }}>
        {Array.from({ length: bars }, (_, i) => {
          const amp = 0.25 + 0.75 * Math.abs(Math.sin(i * 0.9 + f / 6) * Math.cos(i * 0.37 - f / 11));
          const live = f < 70 ? 1 : ease(f, 70, 86, [1, 0.15]);
          return <div key={i} style={{ width: 10 * s, height: 180 * s * (0.08 + amp * live * 0.92), borderRadius: 6 * s, background: `linear-gradient(180deg, ${C.to}, ${C.from})` }} />;
        })}
      </div>
      <div style={{ fontFamily: sans, fontSize: 40 * s, color: C.fg, minHeight: 50 * s }}>
        “{text.slice(0, typed)}”
      </div>
    </div>
  );
};

const Key: React.FC<{ k: string; down: boolean; s: number }> = ({ k, down, s }) => (
  <div
    style={{
      width: 132 * s,
      height: 132 * s,
      borderRadius: 24 * s,
      display: "grid",
      placeItems: "center",
      fontFamily: sans,
      fontWeight: 500,
      fontSize: 56 * s,
      color: down ? C.fg : C.muted,
      background: down ? "#1b1e28" : "#111319",
      boxShadow: down ? `0 0 0 2px ${C.from}, 0 0 40px ${C.from}55` : "0 0 0 1.5px rgba(255,255,255,.08), 0 8px 0 #050608",
      transform: `translateY(${down ? 6 * s : 0}px)`,
    }}
  >
    {k}
  </div>
);

const Keys: React.FC<{ s: number }> = ({ s }) => {
  const f = useCurrentFrame();
  const seq = ["J", "J", "K", "1"];
  const pressed = seq[Math.floor((f - 10) / 18)] ?? "";
  const on = (f - 10) % 18 < 9 && f >= 10;
  return (
    <div style={{ display: "flex", gap: 28 * s }}>
      {["J", "K", "1", "2", "3"].map((k) => (
        <Key key={k} k={k} s={s} down={on && pressed === k} />
      ))}
    </div>
  );
};

const Deploy: React.FC<{ s: number }> = ({ s }) => {
  const f = useCurrentFrame();
  const rows = [
    ["$ npm run setup", C.fg],
    ["✓ D1 database created", C.green],
    ["✓ migrations applied", C.green],
    ["✓ deployed to your Cloudflare account", C.green],
  ] as const;
  return (
    <div style={{ fontFamily: mono, fontSize: 34 * s, lineHeight: 1.7, padding: `${28 * s}px ${44 * s}px`, borderRadius: 24 * s, background: C.panel, boxShadow: "0 0 0 1.5px rgba(255,255,255,.07)", whiteSpace: "pre" }}>
      {rows.map(([t, c], i) => (
        <div key={i} style={{ color: c, opacity: ease(f, 6 + i * 14, 16 + i * 14) }}>{t}</div>
      ))}
    </div>
  );
};

const Guard: React.FC<{ s: number }> = ({ s }) => {
  const f = useCurrentFrame();
  const row = (who: string, how: string, i: number) => (
    <div style={{ display: "flex", gap: 22 * s, alignItems: "center", opacity: ease(f, 6 + i * 16, 22 + i * 16), transform: `translateX(${ease(f, 6 + i * 16, 30 + i * 16, [-20, 0]) * s}px)` }}>
      <span style={{ fontFamily: mono, fontSize: 32 * s, color: C.muted, width: 190 * s }}>{who}</span>
      <span style={{ fontFamily: mono, fontSize: 32 * s, color: C.dim }}>→</span>
      <span style={{ fontFamily: sans, fontSize: 38 * s, color: C.fg, padding: `${12 * s}px ${26 * s}px`, borderRadius: 999, boxShadow: `0 0 0 1.5px ${C.from}88`, background: `${C.from}18` }}>{how}</span>
    </div>
  );
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 30 * s }}>
      {row("agents", "OAuth 2.1", 0)}
      {row("you", "Cloudflare Access, checked again in the Worker", 1)}
    </div>
  );
};

const Cut: React.FC<{ line: string; children: React.ReactNode }> = ({ line, children }) => {
  const f = useCurrentFrame();
  const { vertical } = useLayout();
  const o = Math.min(ease(f, 0, 12), ease(f, CUT - 10, CUT, [1, 0]));
  return (
    <AbsoluteFill style={{ opacity: o, alignItems: "center", justifyContent: "center", flexDirection: "column", gap: vertical ? 90 : 64 }}>
      <div style={{ transform: `translateY(${ease(f, 0, 30, [24, 0])}px)` }}>{children}</div>
      <Headline size={vertical ? 70 : 68} style={{ textAlign: "center", padding: "0 60px" }}>{line}</Headline>
    </AbsoluteFill>
  );
};

/** 22–30 s: one line per feature. */
export const Features: React.FC = () => {
  const { vertical } = useLayout();
  const s = vertical ? 1.15 : 1;
  const cuts: [string, React.ReactNode][] = [
    ["Running jobs at a glance.", <Running scale={vertical ? 0.62 : 0.43} />],
    ["Answer by voice.", <Voice s={s} />],
    ["J / K to move. 1–9 to pick.", <Keys s={vertical ? 1.05 : 1} />],
    ["Self-hosted on your Cloudflare Worker.", <Deploy s={vertical ? 0.82 : 1} />],
    ["OAuth for agents. Cloudflare Access for you.", <Guard s={vertical ? 0.78 : 1} />],
  ];
  return (
    <AbsoluteFill>
      <Backdrop />
      <Glow size={1000} y="42%" opacity={0.35} />
      {cuts.map(([line, el], i) => (
        <Sequence key={i} from={i * CUT} durationInFrames={CUT}>
          <Cut line={line}>{el}</Cut>
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};
