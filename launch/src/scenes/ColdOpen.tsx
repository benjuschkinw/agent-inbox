import React from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { C, mono } from "../theme";
import { Caret, useLayout } from "../ui";

const PROMPT = "codex › ";
const TEXT = "I need a decision.";

/** 0–3 s: black, a caret types the agent's line. */
export const ColdOpen: React.FC = () => {
  const f = useCurrentFrame();
  const { vertical, margin } = useLayout();
  const size = vertical ? 58 : 64;
  const typed = Math.max(0, Math.min(TEXT.length, Math.floor((f - 40) / 4)));
  return (
    <AbsoluteFill style={{ background: C.bg, justifyContent: "center", paddingLeft: margin }}>
      <div style={{ fontFamily: mono, fontSize: size, color: C.fg, whiteSpace: "pre" }}>
        <span style={{ color: C.muted }}>{PROMPT}</span>
        {TEXT.slice(0, typed)}
        <Caret size={size} waitFrom={40 + TEXT.length * 4 + 8} />
      </div>
    </AbsoluteFill>
  );
};
