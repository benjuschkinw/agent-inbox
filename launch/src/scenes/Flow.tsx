import React from "react";
import { AbsoluteFill, Easing, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { B, C, mono, sans } from "../theme";
import { Backdrop, Glow, Landing, Line, Logo, Phone, Tap, Terminal, ease, rise, useLayout } from "../ui";

// Real inbox UI, rendered at 2x from the Worker (see launch/README.md). Image px are 780 wide.
const IMG_W = 780;
// After the unlock the inbox shows the top of its list (agent rows, the claude-code card); you scroll down to codex.
const SCROLL = { chatgpt: 1212, codex: 2545, options: 3524 } as const;
const SCROLL_TO = SCROLL.options;
const TAP_OPTION = { x: 390, y: 4394 };
const SENDBAR_H = 130; // the real sticky send bar (ui/sendbar.png), pinned to the bottom of the screen
const SCREEN_H = 1688; // 844 css px at 2x
/** Camera focus, in image px from the top of the visible screen: notification → question → options → "sent". */
const focusY = (f: number) =>
  f < T.unzoom[1]
    ? interpolate(f, [T.tapPush, T.tapPush + 40, T.list, T.list + 20, T.codex, T.scroll[1]], [560, 482, 482, 800, 800, 813], CLAMP)
    : 921;
const CLAMP = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

export const T = {
  phoneIn: 110,
  push: 180,
  tapPush: 260,
  list: 326, // hold on the agent rows and the first card, then on to the chatgpt and the codex card
  codex: 386,
  scroll: [326, 420] as const,
  zoom: [196, 236] as const, // push in on the notification, then ride along to the question and its options
  tapOption: 440,
  unzoom: [466, 496] as const,
  tapSend: 508,
  received: 528,
  rezoom: [532, 568] as const, // push in again on "1 answer sent"
};

const K: React.FC<{ k: string }> = ({ k }) => <span style={{ color: B.glow ? "#9fb0ff" : C.muted }}>"{k}"</span>;
const S: React.FC<{ s: string }> = ({ s }) => <span style={{ color: C.fg }}>"{s}"</span>;
const P: React.FC<{ children: React.ReactNode }> = ({ children }) => <span style={{ color: C.dim }}>{children}</span>;

const lines = (): Line[] => {
  const l: [React.ReactNode, string?][] = [
    [<><span style={{ color: C.muted }}>codex ›</span> tools/call <span style={{ color: C.to }}>ask</span></>],
    [<P>{"{"}</P>],
    [<>  <K k="question" /><P>: </P><S s="Merge PR #214 although one flaky test is red?" /><P>,</P></>],
    [<>  <K k="options" /><P>: [</P></>],
    [<>    <S s="Merge and mark the test flaky" /><P>,</P></>],
    [<>    <S s="Fix the test first" /><P>,</P></>],
    [<>    <S s="Close the PR" /></>],
    [<>  <P>],</P></>],
    [<>  <K k="recommendation" /><P>: </P><S s="Merge and mark the test flaky" /><P>,</P></>],
    [<>  <K k="deadline" /><P>: </P><S s="2026-12-10T09:00+01:00" /><P>,</P></>],
    [<>  <K k="if_no_answer" /><P>: </P><S s="I leave the PR open." /></>],
    [<P>{"}"}</P>],
  ];
  return [
    ...l.map(([text], i) => ({ text, at: 4 + i * 6 })),
    { text: "… waiting for an answer", color: C.orange, at: 80, until: T.received },
    { text: "✓ answer received", color: C.green, at: T.received },
    { text: '  "Merge and mark the test flaky"', at: T.received + 14 },
    { text: <><span style={{ color: C.muted }}>codex ›</span> marking the test flaky, merging #214</>, at: T.received + 34 },
  ];
};

const STEPS = ["Agent asks", "Phone buzzes", "One tap", "Agent continues"];

const Stepper: React.FC<{ active: number; size: number; compact?: boolean }> = ({ active, size, compact }) =>
  compact ? (
    <div style={{ fontFamily: mono, fontSize: size, color: C.fg }}>
      <span style={{ color: C.to }}>{String(active + 1).padStart(2, "0")}</span>
      <span style={{ color: C.muted }}> / 04 </span> {STEPS[active]}
    </div>
  ) : (
    <div style={{ display: "flex", gap: size * 1.1, fontFamily: mono, fontSize: size }}>
      {STEPS.map((s, i) => (
        <div key={s} style={{ color: i === active ? C.fg : C.muted, display: "flex", alignItems: "center", gap: size * 0.45 }}>
          <span style={{ color: i === active ? C.to : C.dim }}>{String(i + 1).padStart(2, "0")}</span>
          {s}
        </div>
      ))}
    </div>
  );

/** Real push text (src/push.ts, i18n pushAsks/pushBody): who is asking, never the question itself. Newest on top. */
const NOTES = [
  { label: "codex", time: "now" },
  { label: "chatgpt", time: "6m ago" },
  { label: "claude-code", time: "9m ago" },
];

const LockScreen: React.FC<{ w: number }> = ({ w }) => {
  const f = useCurrentFrame();
  const { fps } = useVideoConfig();
  const u = w / 390; // css px of a 390 px wide phone
  const drop = rise(f, fps, T.push, 34);
  return (
    <AbsoluteFill style={{ background: B.glow ? `radial-gradient(120% 70% at 30% 0%, ${C.from}55, transparent 60%), radial-gradient(90% 60% at 100% 100%, ${C.to}44, transparent 60%), #05060a` : "#171614" }}>
      <div style={{ position: "absolute", top: 70 * u, width: "100%", textAlign: "center", fontFamily: sans, color: "rgba(255,255,255,.92)" }}>
        <div style={{ fontSize: 17 * u, fontWeight: 500, opacity: 0.8 }}>Thursday</div>
        <div style={{ fontSize: 84 * u, fontWeight: 600, letterSpacing: "-0.03em", lineHeight: 1.05 }}>4:12</div>
      </div>
      {NOTES.map((n, i) => {
        const y = 250 + (n.label === "codex" ? (1 - drop) * -40 : (i - 1 + drop) * 78);
        return (
          <div
            key={n.label}
            style={{
              position: "absolute",
              left: 12 * u,
              right: 12 * u,
              top: y * u,
              padding: 14 * u,
              borderRadius: 22 * u,
              background: B.glow ? "rgba(48,50,60,.72)" : "#2a2926",
              fontFamily: sans,
              color: "#fff",
              display: "flex",
              gap: 11 * u,
              opacity: n.label === "codex" ? drop : 1,
              transform: n.label === "codex" ? `scale(${0.96 + 0.04 * drop})` : undefined,
            }}
          >
            <div style={{ width: 38 * u, height: 38 * u, borderRadius: 9 * u, background: B.icon.bg, boxShadow: `0 0 0 1px ${C.line}`, display: "grid", placeItems: "center", flex: "none" }}>
              <Logo size={30 * u} small />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 15 * u, fontWeight: 600 }}>
                <span>{n.label} is asking you</span>
                <span style={{ fontWeight: 400, opacity: 0.6, fontSize: 13 * u }}>{n.time}</span>
              </div>
              <div style={{ fontSize: 15 * u, lineHeight: 1.3, opacity: 0.9 }}>Tap to answer.</div>
            </div>
          </div>
        );
      })}
      <Landing x={45 * u} y={283 * u} at={T.push + 20} size={44 * u} />
      <div style={{ position: "absolute", left: "50%", bottom: 8 * u, width: 134 * u, height: 5 * u, marginLeft: -67 * u, borderRadius: 3 * u, background: "rgba(255,255,255,.85)" }} />
    </AbsoluteFill>
  );
};

/** The one sentence that matters in each beat, large enough to read on a phone. */
/** The open questions on the phone, in its order; the one on screen is marked. */
const QUEUE: { agent: string; q: string; due?: string; until: number }[] = [
  { agent: "claude-code", q: "Apply the migration to production now?", until: T.list + 14 },
  { agent: "chatgpt", q: "Which region should the weekly report compare?", until: T.codex - 6 },
  { agent: "codex", q: "Merge PR #214 although one flaky test is red?", due: "due 09:00", until: Infinity },
];

const Queue: React.FC<{ size: number; inline?: boolean }> = ({ size, inline }) => {
  const f = useCurrentFrame();
  const on = QUEUE.findIndex((r) => f < r.until);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: size * (inline ? 0.3 : 0.55) }}>
      {QUEUE.map((r, i) => {
        const o = ease(f, T.tapPush + 16 + i * 6, T.tapPush + 30 + i * 6);
        const lit = i === on && f >= T.list;
        return (
          <div key={r.agent} style={{ opacity: o * (lit || f < T.list ? 1 : 0.45), transform: `translateY(${(1 - o) * 10}px)`, ...(inline ? { display: "flex", alignItems: "baseline", gap: size * 0.5 } : {}) }}>
            <div style={{ fontFamily: mono, fontSize: size * 0.62, color: lit ? C.orange : C.muted, display: "flex", alignItems: "center", gap: size * 0.3, ...(inline ? { width: size * 5.4, flex: "none", whiteSpace: "nowrap" } : {}) }}>
              <span style={{ width: size * 0.32, height: size * 0.32, borderRadius: "50%", background: C.accent, opacity: lit ? 1 : 0.6 }} />
              {r.agent}
              {r.due && !inline && <span style={{ color: C.orange }}>· {r.due}</span>}
            </div>
            <div style={{ fontFamily: sans, fontWeight: 600, fontSize: size, lineHeight: 1.15, letterSpacing: B.headlineTracking, color: C.fg }}>
              {r.q}
              {r.due && inline && <span style={{ fontFamily: mono, fontWeight: 400, fontSize: size * 0.62, letterSpacing: 0, color: C.orange, marginLeft: size * 0.4, whiteSpace: "nowrap" }}>{r.due}</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
};

const BEATS: { from: number; label: string; text?: string; queue?: true }[] = [
  { from: 0, label: "codex asks", text: "Merge PR #214 although one flaky test is red?" },
  { from: T.tapPush + 10, label: "3 open · one inbox", queue: true },
  { from: T.tapOption + 4, label: "you answer", text: "Merge and mark the test flaky" },
  { from: T.received, label: "codex continues", text: "Marking the test flaky, merging #214." },
];

const Caption: React.FC<{ size: number; width: number; inline?: boolean; style: React.CSSProperties }> = ({ size, width, inline, style }) => {
  const f = useCurrentFrame();
  return (
    <div style={{ position: "absolute", width, ...style }}>
      {BEATS.map((b, i) => {
        const next = BEATS[i + 1]?.from;
        const o = Math.min(ease(f, b.from + (i ? 0 : 6), b.from + 16), next === undefined ? 1 : ease(f, next - 8, next, [1, 0]));
        if (o <= 0) return null;
        return (
          <div key={i} style={{ position: "absolute", top: 0, width, opacity: o, transform: `translateY(${(1 - o) * 12}px)` }}>
            <div style={{ fontFamily: mono, fontSize: size * 0.5, color: b.label === "you answer" ? C.orange : C.muted, marginBottom: size * 0.25 }}>{b.label}</div>
            {b.queue ? (
              <Queue size={size * (inline ? 0.6 : 0.46)} inline={inline} />
            ) : (
              <div style={{ fontFamily: sans, fontWeight: 600, fontSize: size, lineHeight: 1.12, letterSpacing: B.headlineTracking, color: C.fg, textWrap: "balance" } as React.CSSProperties}>{b.text}</div>
            )}
          </div>
        );
      })}
    </div>
  );
};

/** What the phone screen shows over time. */
const Screen: React.FC<{ w: number }> = ({ w }) => {
  const f = useCurrentFrame();
  const k = w / IMG_W;
  // An ordinary unlock (swipe up) brings back the open inbox at the top of its list; a notification tap would jump
  // straight to one question (src/pwa.ts), so the film does not tap one.
  const unlock = interpolate(f, [T.tapPush - 4, T.tapPush + 22], [0, 1], { ...CLAMP, easing: Easing.inOut(Easing.cubic) });
  const swipe = interpolate(f, [T.tapPush - 14, T.tapPush + 16], [0, 1], { ...CLAMP, easing: Easing.out(Easing.cubic) });
  const swipeO = Math.min(ease(f, T.tapPush - 14, T.tapPush - 8), ease(f, T.tapPush + 10, T.tapPush + 20, [1, 0]));
  const scroll = interpolate(f, [T.list, T.list + 20, T.list + 30, T.codex - 10, T.codex, T.scroll[1]], [0, SCROLL.chatgpt, SCROLL.chatgpt, SCROLL.codex, SCROLL.codex, SCROLL.options], { ...CLAMP, easing: Easing.inOut(Easing.cubic) });
  const tapped = f >= T.tapOption + 4;
  const sent = ease(f, T.tapSend + 8, T.tapSend + 22);
  const ty = (yImg: number) => (yImg - SCROLL_TO) * k;
  return (
    <AbsoluteFill>
      <AbsoluteFill style={{ background: "#000" }}>
        <Img src={staticFile(tapped ? "ui/question-tapped.png" : "ui/question.png")} style={{ position: "absolute", width: w, top: -scroll * k }} />
        <Img src={staticFile("ui/sent.png")} style={{ position: "absolute", width: w, top: 0, opacity: sent }} />
        <Img src={staticFile("ui/sendbar.png")} style={{ position: "absolute", width: w, top: (SCREEN_H - SENDBAR_H) * k }} />
      </AbsoluteFill>
      {unlock < 1 && (
        <AbsoluteFill style={{ transform: `translateY(${-unlock * SCREEN_H * k}px)` }}>
          <LockScreen w={w} />
        </AbsoluteFill>
      )}
      {swipeO > 0 && (
        <div style={{ position: "absolute", left: w * 0.43, top: (SCREEN_H * (1 - 0.4 * swipe) - 0.07 * IMG_W) * k, width: w * 0.14, height: w * 0.14, borderRadius: "50%", background: "rgba(255,255,255,.35)", boxShadow: "0 0 0 2px rgba(255,255,255,.5)", opacity: swipeO }} />
      )}
      <Tap x={TAP_OPTION.x * k} y={ty(TAP_OPTION.y)} at={T.tapOption} size={w * 0.18} />
      <Tap x={390 * k} y={(SCREEN_H - SENDBAR_H / 2) * k} at={T.tapSend} size={w * 0.18} />
      <Landing x={390 * k} y={823 * k} at={T.received} size={w * 0.16} />
    </AbsoluteFill>
  );
};

/** 9–20 s: the MCP `ask` call, the push, the real question card, a tap, and the agent carries on. */
export const Flow: React.FC = () => {
  const f = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { vertical, margin } = useLayout();
  // Camera push-in on the phone: 0 → 1 while zooming in, back to 0 before "Send".
  const push = Math.max(Math.min(ease(f, T.zoom[0], T.zoom[1]), ease(f, T.unzoom[0], T.unzoom[1], [1, 0])), ease(f, T.rezoom[0], T.rezoom[1]));
  const active = f < T.push - 10 ? 0 : f < T.scroll[0] ? 1 : f < T.received ? 2 : 3;
  const phoneIn = rise(f, fps, T.phoneIn, 50);
  const w = vertical ? 540 : 400;
  const frameW = w + Math.round(w * 0.035) * 2;
  const term = vertical
    ? { left: margin, top: 330, width: 1080 - 2 * margin, font: 17 } // 13 JSON lines must end above the phone (top 760)
    : { left: margin, top: 560, width: 860, font: 18 };
  const phone = vertical ? { left: (1080 - frameW) / 2, top: 760 } : { left: 1320, top: 125 };
  return (
    <AbsoluteFill>
      <Backdrop />
      <Glow size={900} x={vertical ? "50%" : "76%"} y={vertical ? "68%" : "52%"} opacity={0.55 * phoneIn} />
      <div style={{ position: "absolute", top: vertical ? 74 : 108, left: margin, right: margin, opacity: ease(f, 0, 20) }}>
        <Stepper active={active} size={vertical ? 34 : 22} compact={vertical} />
      </div>
      <Terminal
        title="~/repo · codex · MCP"
        lines={lines()}
        width={term.width}
        font={term.font}
        style={{ left: term.left, top: term.top, opacity: ease(f, 0, 16) * (1 - 0.75 * push), transform: `translateY(${ease(f, 0, 30, [16, 0])}px)` }}
      />
      <Caption size={vertical ? 50 : 84} inline={vertical} width={vertical ? 1080 - 2 * margin : 860} style={{ left: margin, top: vertical ? 150 : 170 }} />
      {(() => {
        // The push-in keeps the card's focus point F on screen and carries it to the target point.
        const bezel = Math.round(w * 0.035);
        const k = w / IMG_W;
        const F = { x: phone.left + bezel + w / 2, y: phone.top + bezel + focusY(f) * k };
        const target = vertical ? { x: 540, y: 1060 } : { x: 1495, y: 560 };
        const z = 1 + ((vertical ? 1.75 : 2.2) - 1) * push;
        // The phone lives in its own viewport so the zoomed screen never covers the caption.
        const clip = vertical ? { left: 0, top: 330 } : { left: 1080, top: 0 };
        const fade = vertical ? "linear-gradient(to bottom, transparent 0, #000 48px)" : "linear-gradient(to right, transparent 0, #000 48px)";
        return (
          <div style={{ position: "absolute", ...clip, right: 0, bottom: 0, overflow: "hidden", WebkitMaskImage: fade, maskImage: fade }}>
          <Phone
            w={w}
            style={{
              left: phone.left - clip.left,
              top: phone.top - clip.top,
              opacity: phoneIn,
              transformOrigin: `${F.x - phone.left}px ${F.y - phone.top}px`,
              transform: `translate(${(target.x - F.x) * push}px, ${(target.y - F.y) * push + (1 - phoneIn) * 80}px) scale(${z})`,
            }}
          >
            <Screen w={w} />
          </Phone>
          </div>
        );
      })()}
    </AbsoluteFill>
  );
};
