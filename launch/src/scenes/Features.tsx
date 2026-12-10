import React from "react";
import { AbsoluteFill, Easing, Img, Sequence, interpolate, staticFile, useCurrentFrame } from "remotion";
import { B, C, mono, sans } from "../theme";
import { Backdrop, Glow, Headline, ease, useLayout } from "../ui";

export const CUT = 120; // 2 s per feature
const CLAMP = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

/** A window onto real UI screenshots (2x, 780 px wide): layers cross-fade, `y` pans in image pixels. */
const Screen: React.FC<{ layers: [string, number][]; y: number; scale: number; h?: number; children?: React.ReactNode }> = ({ layers, y, scale, h = 1090, children }) => (
  <div style={{ position: "relative", width: 780 * scale, height: h * scale, overflow: "hidden", borderRadius: 28 * scale, boxShadow: `0 0 0 1.5px ${C.line}`, background: C.bg }}>
    {layers.map(([src, o]) => (
      <Img key={src} src={staticFile(`ui/${src}.png`)} style={{ position: "absolute", left: 0, top: -y * scale, width: 780 * scale, opacity: o }} />
    ))}
    <div style={{ position: "absolute", left: 0, top: -y * scale, width: 780 * scale }}>{children}</div>
  </div>
);

/** Running tab, cropped from the real UI screenshot (jobs only). */
const Running: React.FC<{ scale: number }> = ({ scale }) => {
  const f = useCurrentFrame();
  return <Screen layers={[["running", 1]]} y={744 + ease(f, 0, CUT, [0, 20])} scale={scale} />;
};

/** The real answer field: a live waveform while recording, then the transcript lands in the field. */
const Voice: React.FC<{ scale: number }> = ({ scale }) => {
  const f = useCurrentFrame();
  const done = ease(f, 70, 80);
  const bars = 30;
  return (
    <Screen layers={[["voice-rec", 1], ["voice-done", done]]} y={1250 + ease(f, 0, CUT, [0, 30])} scale={scale}>
      {/* textarea of the first card: x 74–706, y 1872–2108 in image pixels */}
      <div style={{ position: "absolute", left: 104 * scale, top: 1890 * scale, width: 572 * scale, height: 200 * scale, display: "flex", gap: 8 * scale, alignItems: "center", opacity: 1 - done }}>
        {Array.from({ length: bars }, (_, i) => {
          const amp = 0.2 + 0.8 * Math.abs(Math.sin(i * 0.9 + f / 5) * Math.cos(i * 0.37 - f / 9));
          return <div key={i} style={{ flex: 1, height: `${12 + amp * 80}%`, borderRadius: 6 * scale, background: C.accent }} />;
        })}
      </div>
    </Screen>
  );
};

const Key: React.FC<{ k: string; down: boolean; s: number }> = ({ k, down, s }) => (
  <div
    style={{
      width: 112 * s,
      height: 112 * s,
      borderRadius: 22 * s,
      display: "grid",
      placeItems: "center",
      fontFamily: sans,
      fontWeight: 600,
      fontSize: 52 * s,
      color: down ? C.bg : C.fg,
      background: down ? C.accent : C.panel,
      boxShadow: `0 0 0 1.5px ${down ? C.accent : C.line}, 0 ${down ? 2 : 8}px 0 #000`,
      transform: `translateY(${down ? 6 * s : 0}px)`,
    }}
  >
    {k}
  </div>
);

/** J / K moves the focus ring through the real inbox list; the view follows it. */
const PRESSES: [number, string][] = [[24, "J"], [60, "J"], [94, "K"]];
const TOPS = [688, 2270, 3482]; // card tops in image pixels: the view shows the focused card's ring and title
const Keys: React.FC<{ scale: number }> = ({ scale }) => {
  const f = useCurrentFrame();
  let target = 0; // card focused after each press, independent of the current frame
  let card = 0;
  let y = TOPS[0] - 150;
  for (const [at, k] of PRESSES) {
    target += k === "J" ? 1 : -1;
    y = interpolate(f, [at, at + 22], [y, TOPS[target] - 150], { ...CLAMP, easing: Easing.bezier(0.22, 1, 0.36, 1) });
    if (f >= at) card = target;
  }
  const down = PRESSES.find(([at]) => f >= at && f < at + 10)?.[1];
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 30 * scale }}>
      <Screen layers={[[`jk${card + 1}`, 1]]} y={y} scale={scale} h={920} />
      <div style={{ display: "flex", gap: 22 * scale }}>
        {["J", "K"].map((k) => <Key key={k} k={k} s={scale} down={down === k} />)}
      </div>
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
    <div style={{ fontFamily: mono, fontSize: 34 * s, lineHeight: 1.7, padding: `${28 * s}px ${44 * s}px`, borderRadius: 24 * s, background: C.panel, boxShadow: `0 0 0 1.5px ${C.line}`, whiteSpace: "pre" }}>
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
      <span style={{ fontFamily: sans, fontSize: 38 * s, color: C.fg, padding: `${12 * s}px ${26 * s}px`, borderRadius: 999, boxShadow: B.glow ? `0 0 0 1.5px ${C.from}88` : `0 0 0 1.5px ${C.dim}`, background: B.glow ? `${C.from}18` : C.panel }}>{how}</span>
    </div>
  );
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 30 * s }}>
      {row("agents", "OAuth 2.1", 0)}
      {row("you", "Cloudflare Access", 1)}
      {row("worker", "checks Access again", 2)}
    </div>
  );
};

/** One feature: headline on the shared left margin, the proof beside it (landscape) or above it (portrait). */
const Cut: React.FC<{ line: string; stack?: boolean; children: React.ReactNode }> = ({ line, stack, children }) => {
  const f = useCurrentFrame();
  const { vertical, margin } = useLayout();
  const o = Math.min(ease(f, 0, 12), ease(f, CUT - 10, CUT, [1, 0]));
  const enter = ease(f, 0, 30, [24, 0]);
  // `\n` marks the landscape line break; portrait wraps naturally at its narrower measure.
  const head = <Headline size={vertical ? 76 : 74} style={{ whiteSpace: "pre-line", transform: `translateY(${enter}px)` }}>{vertical ? line.replace("\n", " ") : line}</Headline>;
  if (!vertical && stack)
    return (
      <AbsoluteFill style={{ opacity: o, padding: `0 ${margin}px`, justifyContent: "center", gap: 70 }}>
        <Headline size={74} style={{ maxWidth: 1500, transform: `translateY(${enter}px)` }}>{line.replace("\n", " ")}</Headline>
        <div style={{ transform: `translateY(${enter}px)` }}>{children}</div>
      </AbsoluteFill>
    );
  return vertical ? (
    <AbsoluteFill style={{ opacity: o, padding: `0 ${margin}px`, justifyContent: "center", gap: 110 }}>
      <div style={{ alignSelf: "center", transform: `translateY(${enter}px)` }}>{children}</div>
      {head}
    </AbsoluteFill>
  ) : (
    <AbsoluteFill style={{ opacity: o, flexDirection: "row", alignItems: "center", paddingLeft: margin }}>
      <div style={{ width: 900 }}>{head}</div>
      <div style={{ flex: 1, display: "flex", justifyContent: "center", paddingRight: margin / 2, transform: `translateY(${enter}px)` }}>{children}</div>
    </AbsoluteFill>
  );
};

/** 20–30 s: one line per feature. */
export const Features: React.FC = () => {
  const { vertical } = useLayout();
  const phone = vertical ? 1.08 : 0.86;
  const cuts: [string, React.ReactNode, boolean?][] = [
    ["Running jobs\nat a glance.", <Running scale={phone} />],
    ["Answer by voice.", <Voice scale={phone} />],
    ["J / K to jump\nbetween questions.", <Keys scale={phone} />],
    ["Self-hosted on your\nCloudflare Worker.", <Deploy s={vertical ? 1.05 : 1.5} />, true],
    ["OAuth for agents.\nCloudflare Access for you.", <Guard s={vertical ? 1.25 : 1.75} />, true],
  ];
  return (
    <AbsoluteFill>
      <Backdrop />
      <Glow size={1000} y="42%" opacity={0.35} />
      {cuts.map(([line, el, stack], i) => (
        <Sequence key={i} from={i * CUT} durationInFrames={CUT}>
          <Cut line={line} stack={stack}>{el}</Cut>
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};
