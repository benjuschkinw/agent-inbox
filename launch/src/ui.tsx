import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { MARKS } from "./logo";
import { B, C, EASE, GRAD, MARGIN, mono, sans } from "./theme";

/** Portrait (9:16) or landscape (16:9). Sizes are authored for a 1080 px short side. */
export function useLayout() {
  const { width, height } = useVideoConfig();
  const vertical = height > width;
  return { vertical, width, height, margin: vertical ? MARGIN.portrait : MARGIN.landscape };
}

export const ease = (frame: number, from: number, to: number, out: [number, number] = [0, 1]) =>
  interpolate(frame, [from, to], out, { easing: EASE, extrapolateLeft: "clamp", extrapolateRight: "clamp" });

/** Entrance progress 0..1 on the same easing curve as everything else (one easing family). */
export const rise = (frame: number, _fps: number, delay = 0, durationInFrames = 40) => ease(frame, delay, delay + durationInFrames);

/** Scene wrapper: fades in and out at the edges of its Sequence. */
export const Scene: React.FC<{ duration: number; fadeIn?: number; fadeOut?: number; children: React.ReactNode }> = ({
  duration,
  fadeIn = 14,
  fadeOut = 14,
  children,
}) => {
  const f = useCurrentFrame();
  const opacity = Math.min(fadeIn ? ease(f, 0, fadeIn) : 1, fadeOut ? ease(f, duration - fadeOut, duration, [1, 0]) : 1);
  return <AbsoluteFill style={{ opacity }}>{children}</AbsoluteFill>;
};

/** Flat stage; only the classic look keeps its dot grid. */
export const Backdrop: React.FC = () => (
  <AbsoluteFill style={{ background: C.bg }}>
    {B.glow ? (
    <AbsoluteFill
      style={{
        backgroundImage: `radial-gradient(${B.grid} 1.2px, transparent 1.2px)`,
        backgroundSize: "36px 36px",
        maskImage: "radial-gradient(ellipse at 50% 45%, black 10%, transparent 70%)",
        WebkitMaskImage: "radial-gradient(ellipse at 50% 45%, black 10%, transparent 70%)",
      }}
    />
    ) : null}
  </AbsoluteFill>
);

/** Soft accent glow behind something. */
export const Glow: React.FC<{ x?: string; y?: string; size: number; opacity?: number }> = ({ x = "50%", y = "50%", size, opacity = 1 }) =>
  !B.glow ? null : (
  <div
    style={{
      position: "absolute",
      left: x,
      top: y,
      width: size,
      height: size,
      transform: "translate(-50%,-50%)",
      borderRadius: "50%",
      background: `radial-gradient(circle, ${C.from}66 0%, ${C.to}33 35%, transparent 70%)`,
      filter: "blur(40px)",
      opacity,
    }}
  />
);

/** The payoff line of a two-line claim: gradient (classic), highlighter stroke (post) or full colour after a muted set-up (bright). */
export const GradientText: React.FC<{ children: React.ReactNode; style?: React.CSSProperties }> = ({ children, style }) => {
  if (B.emphasis === "gradient")
    return <span style={{ background: GRAD, WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent", ...style }}>{children}</span>;
  if (B.emphasis === "highlight")
    return (
      <span style={{ backgroundImage: `linear-gradient(${B.accent}, ${B.accent})`, backgroundSize: "100% 42%", backgroundPosition: "0 82%", backgroundRepeat: "no-repeat", padding: "0 .08em", boxDecorationBreak: "clone", WebkitBoxDecorationBreak: "clone", ...style }}>
        {children}
      </span>
    );
  return <span style={{ color: C.fg, ...style }}>{children}</span>;
};

/** Colour of the set-up line before a payoff line. */
export const setupColor = B.emphasis === "bright" ? C.muted : C.fg;

/** The brand's mark, optionally drawn on (progress 0..1); the accent element fades in last. */
export const Logo: React.FC<{ size: number; draw?: number; blinkFrame?: number; variant?: "brand" | "mono"; small?: boolean; color?: string; accent?: string }> = ({
  size,
  draw = 1,
  blinkFrame,
  variant = "brand",
  small = false,
  color,
  accent,
}) => {
  const id = React.useId().replace(/:/g, "");
  const m = MARKS[B.mark];
  const cut = small ? m.small : m.display;
  const fg = color ?? C.fg;
  const stroke = variant === "brand" && B.gradient && !color ? `url(#${id})` : fg;
  const acc = accent ?? (variant === "mono" ? fg : C.accent);
  const blink = blinkFrame === undefined ? 1 : Math.floor(blinkFrame / 32) % 2 === 0 ? 1 : 0.2;
  const n = cut.paths.length;
  const dash = (i: number) => {
    const p = Math.max(0, Math.min(1, draw * (n + 0.6) - i * 0.8));
    return { strokeDasharray: 1, strokeDashoffset: 1 - p };
  };
  const a = cut.accent;
  const accentOpacity = Math.max(0, Math.min(1, draw * 3 - 2)) * (B.id === "classic" ? 1 : blink);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${m.grid} ${m.grid}`} style={{ overflow: "visible", display: "block" }}>
      {B.gradient ? (
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2={m.grid} y2={m.grid} gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor={B.gradient[0]} />
            <stop offset="1" stopColor={B.gradient[1]} />
          </linearGradient>
        </defs>
      ) : null}
      <g fill="none" stroke={stroke} strokeWidth={cut.stroke} strokeLinecap={m.caps} strokeLinejoin={m.joins} strokeMiterlimit={10}>
        {cut.paths.map((d, i) => (
          <path key={i} d={d} pathLength={1} style={{ ...dash(i), opacity: B.id === "classic" && i === 2 ? blink : 1 }} />
        ))}
      </g>
      {a?.kind === "path" ? <path d={a.d} fill={acc} opacity={accentOpacity} /> : null}
      {a?.kind === "circle" ? <circle cx={a.cx} cy={a.cy} r={a.r} fill={acc} opacity={accentOpacity} /> : null}
      {a?.kind === "rect" ? <rect x={a.x} y={a.y} width={a.w} height={a.h} rx={a.rx} fill={acc} opacity={accentOpacity} transform={a.rotate ? `rotate(${a.rotate} ${a.x! + a.w! / 2} ${a.y! + a.h! / 2})` : undefined} /> : null}
    </svg>
  );
};

/** Mark + wordmark, the lockup used on the end card and the stills. */
export const Lockup: React.FC<{ size: number; color?: string; accent?: string; variant?: "brand" | "mono" }> = ({ size, color, accent, variant }) => (
  <div style={{ display: "flex", alignItems: "center", gap: size * 0.22 }}>
    <Logo size={size} color={color} accent={accent} variant={variant} />
    <span
      style={{
        fontFamily: sans,
        fontWeight: B.wordmarkWeight,
        fontSize: size * 0.56,
        letterSpacing: B.wordmarkTracking,
        color: color ?? C.fg,
        lineHeight: 1,
        fontFeatureSettings: '"ss01", "cv11"',
      }}
    >
      {B.wordmark}
    </span>
  </div>
);

/** Generic rounded phone, drawn here (no device likeness). `w` is the screen width in px. */
export const Phone: React.FC<{ w: number; children: React.ReactNode; style?: React.CSSProperties }> = ({ w, children, style }) => {
  const h = Math.round((w * 844) / 390);
  const bezel = Math.round(w * 0.035);
  return (
    <div
      style={{
        position: "absolute",
        width: w + bezel * 2,
        height: h + bezel * 2,
        padding: bezel,
        borderRadius: w * 0.15,
        background: B.glow ? "linear-gradient(160deg,#2a2d36,#121319 40%,#0b0c10)" : "#1c1b19",
        boxShadow: B.glow ? `0 0 0 1.5px rgba(255,255,255,.08), 0 40px 120px rgba(0,0,0,.6), 0 0 160px ${C.from}22` : `0 0 0 1.5px ${C.line}`,
        ...style,
      }}
    >
      <div style={{ position: "relative", width: w, height: h, borderRadius: w * 0.12, overflow: "hidden", background: "#000" }}>
        {children}
        <div
          style={{
            position: "absolute",
            top: w * 0.03,
            left: "50%",
            width: w * 0.045,
            height: w * 0.045,
            transform: "translateX(-50%)",
            borderRadius: "50%",
            background: "#000",
            boxShadow: "0 0 0 1px rgba(255,255,255,.06)",
          }}
        />
      </div>
    </div>
  );
};

export type Line = { text: React.ReactNode; color?: string; at: number; until?: number };

/** Terminal panel. Lines appear at their own frame `at`. */
export const Terminal: React.FC<{
  title: string;
  lines: Line[];
  width: number;
  height?: number;
  font?: number;
  caret?: boolean;
  style?: React.CSSProperties;
}> = ({ title, lines, width, height, font = 24, caret = true, style }) => {
  const f = useCurrentFrame();
  const shown = lines.filter((l) => f >= l.at && (l.until === undefined || f < l.until));
  return (
    <div
      style={{
        position: "absolute",
        width,
        height,
        borderRadius: 22,
        background: B.glow ? "rgba(13,15,20,.88)" : C.panel,
        boxShadow: B.glow ? "0 0 0 1.5px rgba(255,255,255,.07), 0 30px 90px rgba(0,0,0,.5)" : `0 0 0 1.5px ${C.line}`,
        fontFamily: mono,
        fontSize: font,
        lineHeight: 1.55,
        color: C.fg,
        overflow: "hidden",
        ...style,
      }}
    >
      <div style={{ padding: `${font * 0.6}px ${font * 1.2}px`, borderBottom: `1px solid ${C.line}`, color: C.muted, fontSize: font * 0.8 }}>{title}</div>
      <div style={{ padding: `${font * 0.8}px ${font * 1.2}px`, whiteSpace: "pre" }}>
        {shown.map((l, i) => (
          <div key={i} style={{ color: l.color ?? C.fg, opacity: ease(f, l.at, l.at + 10) }}>
            {l.text}
            {caret && i === shown.length - 1 ? <Caret size={font} /> : null}
          </div>
        ))}
      </div>
    </div>
  );
};

export const Caret: React.FC<{ size: number }> = ({ size }) => {
  const f = useCurrentFrame();
  return (
    <span
      style={{
        display: "inline-block",
        width: size * 0.55,
        height: size * 1.05,
        marginLeft: size * 0.15,
        verticalAlign: "-0.18em",
        background: C.fg,
        opacity: Math.floor(f / 32) % 2 === 0 ? 0.9 : 0,
      }}
    />
  );
};

/** Expanding ring for a tap at (x, y). */
export const Tap: React.FC<{ x: number; y: number; at: number; size?: number }> = ({ x, y, at, size = 70 }) => {
  const f = useCurrentFrame();
  if (f < at - 8 || f > at + 40) return null;
  const press = ease(f, at - 8, at, [0, 1]) * ease(f, at + 6, at + 24, [1, 0]);
  const ring = ease(f, at, at + 36);
  return (
    <>
      <div
        style={{
          position: "absolute",
          left: x - size / 2,
          top: y - size / 2,
          width: size,
          height: size,
          borderRadius: "50%",
          background: "rgba(255,255,255,.35)",
          opacity: press,
          transform: `scale(${0.7 + press * 0.3})`,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: x - size / 2,
          top: y - size / 2,
          width: size,
          height: size,
          borderRadius: "50%",
          border: "3px solid rgba(255,255,255,.7)",
          opacity: 1 - ring,
          transform: `scale(${1 + ring * 1.2})`,
        }}
      />
    </>
  );
};

export const Headline: React.FC<{ children: React.ReactNode; size: number; style?: React.CSSProperties }> = ({ children, size, style }) => (
  <div style={{ fontFamily: sans, fontWeight: 600, fontSize: size, letterSpacing: B.headlineTracking, lineHeight: 1.08, color: C.fg, ...style }}>{children}</div>
);
