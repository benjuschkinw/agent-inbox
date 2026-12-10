import React from "react";
import { AbsoluteFill, Easing, Img, Sequence, interpolate, staticFile, useCurrentFrame } from "remotion";
import { B, C, mono, sans } from "../theme";
import { Backdrop, Glow, Headline, ease, useLayout } from "../ui";

export const CUT = 120; // features run CUT × 5 frames in all
const CLAMP = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

/** A window onto real UI screenshots (2x, 780 px wide): layers cross-fade, `y` pans in image pixels. */
const Screen: React.FC<{ layers: [string, number][]; y: number; scale: number; h?: number; children?: React.ReactNode }> = ({ layers, y, scale, h = 980, children }) => (
  <div style={{ position: "relative", width: 780 * scale, height: h * scale, overflow: "hidden", borderRadius: 28 * scale, boxShadow: `0 0 0 1.5px ${C.line}`, background: C.bg }}>
    {layers.map(([src, o]) => (
      <Img key={src} src={staticFile(`ui/${src}.png`)} style={{ position: "absolute", left: 0, top: -y * scale, width: 780 * scale, opacity: o }} />
    ))}
    <div style={{ position: "absolute", left: 0, top: -y * scale, width: 780 * scale }}>{children}</div>
  </div>
);

/** Running tab, cropped from the real UI screenshot: "Needs you" first, then the view pans down to "Runs without you". */
const Running: React.FC<{ scale: number }> = ({ scale }) => {
  const f = useCurrentFrame();
  return <Screen layers={[["running", 1]]} y={820 + ease(f, 24, 104, [0, 260])} scale={scale} />;
};

/** The real answer field: a live waveform while recording, then the transcript lands in the field. */
const Voice: React.FC<{ scale: number }> = ({ scale }) => {
  const f = useCurrentFrame();
  const done = ease(f, 70, 80);
  const bars = 30;
  return (
    <Screen layers={[["voice-rec", 1], ["voice-done", done]]} y={2177 + ease(f, 0, CUT, [0, 30])} scale={scale}>
      {/* textarea of the first card: x 74–706, y 2799–3035 in image pixels */}
      <div style={{ position: "absolute", left: 104 * scale, top: 2817 * scale, width: 572 * scale, height: 200 * scale, display: "flex", gap: 8 * scale, alignItems: "center", opacity: 1 - done }}>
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
const TOPS = [829, 3189, 4642]; // card tops in image pixels: the view shows the focused card's ring and title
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
  return <Screen layers={[[`jk${card + 1}`, 1]]} y={y} scale={scale} />;
};

const KeyRow: React.FC<{ scale: number }> = ({ scale }) => {
  const f = useCurrentFrame();
  const down = PRESSES.find(([at]) => f >= at && f < at + 10)?.[1];
  return (
    <div style={{ display: "flex", gap: 22 * scale }}>
      {["J", "K"].map((k) => <Key key={k} k={k} s={scale} down={down === k} />)}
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
const Cut: React.FC<{ line: string; dur: number; stack?: boolean; children: React.ReactNode }> = ({ line, dur, stack, children }) => {
  const f = useCurrentFrame();
  const { vertical, margin } = useLayout();
  const o = Math.min(ease(f, 0, 12), ease(f, dur - 10, dur, [1, 0]));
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

/** Running → voice → J/K: one phone window stays on screen while the real UI changes inside it. */
const PHONE_CUTS: [string, number][] = [["What needs you,\nwhat runs alone.", 110], ["Answer by voice.", 120], ["J / K to jump\nbetween questions.", 120]];
const PHONE_END = PHONE_CUTS.reduce((t, [, d]) => t + d, 0);
const starts = PHONE_CUTS.map((_, i) => PHONE_CUTS.slice(0, i).reduce((t, [, d]) => t + d, 0));
const XF = 12; // cross-fade frames inside the window

const PhoneSection: React.FC = () => {
  const f = useCurrentFrame();
  const { vertical, margin } = useLayout();
  const scale = vertical ? 1.08 : 0.86;
  const o = Math.min(ease(f, 0, 12), ease(f, PHONE_END - 10, PHONE_END, [1, 0]));
  const enter = ease(f, 0, 30, [24, 0]);
  const keys = Math.min(ease(f, starts[2], starts[2] + XF), 1);
  const views = [<Running scale={scale} />, <Voice scale={scale} />, <Keys scale={scale} />];
  const phone = (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 30 * scale, transform: `translateY(${enter}px)` }}>
      <div style={{ position: "relative", width: 780 * scale, height: 980 * scale }}>
        {views.map((v, i) => (
          <Sequence key={i} from={starts[i]} durationInFrames={PHONE_CUTS[i][1] + XF} layout="none">
            <div style={{ position: "absolute", inset: 0, opacity: i === 0 ? 1 : ease(f, starts[i], starts[i] + XF) }}>{v}</div>
          </Sequence>
        ))}
      </div>
      <div style={{ opacity: keys, height: 120 * scale }}>
        <Sequence from={starts[2]} layout="none"><KeyRow scale={scale} /></Sequence>
      </div>
    </div>
  );
  const heads = (
    <div style={{ display: "grid" }}>
      {PHONE_CUTS.map(([line, dur], i) => {
        const a = starts[i];
        const ho = Math.min(i === 0 ? 1 : ease(f, a, a + 12), i === PHONE_CUTS.length - 1 ? 1 : ease(f, a + dur - 8, a + dur, [1, 0]));
        return (
          <Headline key={i} size={vertical ? 76 : 74} style={{ gridArea: "1 / 1", whiteSpace: "pre-line", opacity: ho, transform: `translateY(${ease(f, a, a + 24, [i === 0 ? 0 : 16, 0])}px)` }}>
            {vertical ? line.replace("\n", " ") : line}
          </Headline>
        );
      })}
    </div>
  );
  return vertical ? (
    <AbsoluteFill style={{ opacity: o, padding: `0 ${margin}px`, justifyContent: "center", gap: 90 }}>
      <div style={{ alignSelf: "center" }}>{phone}</div>
      {heads}
    </AbsoluteFill>
  ) : (
    <AbsoluteFill style={{ opacity: o, flexDirection: "row", alignItems: "center", paddingLeft: margin }}>
      <div style={{ width: 900 }}>{heads}</div>
      <div style={{ flex: 1, display: "flex", justifyContent: "center", paddingRight: margin / 2 }}>{phone}</div>
    </AbsoluteFill>
  );
};

/** 20–30 s: the phone features, then setup, then security (held longest: three relationships to read). */
const DEPLOY = 100;
export const Features: React.FC = () => {
  const { vertical } = useLayout();
  const guard = CUT * 5 - PHONE_END - DEPLOY;
  return (
    <AbsoluteFill>
      <Backdrop />
      <Glow size={1000} y="42%" opacity={0.35} />
      <Sequence durationInFrames={PHONE_END}><PhoneSection /></Sequence>
      <Sequence from={PHONE_END} durationInFrames={DEPLOY}>
        <Cut line={"Self-hosted on your\nCloudflare Worker."} dur={DEPLOY} stack><Deploy s={vertical ? 1.05 : 1.5} /></Cut>
      </Sequence>
      <Sequence from={PHONE_END + DEPLOY} durationInFrames={guard}>
        <Cut line={"OAuth for agents.\nCloudflare Access for you."} dur={guard} stack><Guard s={vertical ? 1.25 : 1.75} /></Cut>
      </Sequence>
    </AbsoluteFill>
  );
};
