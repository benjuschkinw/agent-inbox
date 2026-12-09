import React from "react";
import { AbsoluteFill, Sequence } from "remotion";
import { ColdOpen } from "./scenes/ColdOpen";
import { EndCard } from "./scenes/EndCard";
import { CUT, Features } from "./scenes/Features";
import { Flow } from "./scenes/Flow";
import { Problem } from "./scenes/Problem";
import { Reveal } from "./scenes/Reveal";
import { Scene } from "./ui";

const s = (sec: number) => Math.round(sec * 60);

export const SCENES = [
  { name: "cold-open", from: 0, dur: s(3), el: <ColdOpen />, fadeIn: 0 },
  { name: "problem", from: s(3), dur: s(5), el: <Problem /> },
  { name: "reveal", from: s(8), dur: s(3), el: <Reveal /> },
  { name: "flow", from: s(11), dur: s(11), el: <Flow /> },
  { name: "features", from: s(22), dur: CUT * 5, el: <Features />, fadeIn: 0, fadeOut: 0 },
  { name: "end", from: s(30), dur: s(5), el: <EndCard />, fadeOut: 0 },
];
export const LAUNCH_FRAMES = s(35);

export const Launch: React.FC = () => (
  <AbsoluteFill style={{ background: "#000" }}>
    {SCENES.map((sc) => (
      <Sequence key={sc.name} name={sc.name} from={sc.from} durationInFrames={sc.dur}>
        <Scene duration={sc.dur} fadeIn={sc.fadeIn ?? 14} fadeOut={sc.fadeOut ?? 14}>
          {sc.el}
        </Scene>
      </Sequence>
    ))}
  </AbsoluteFill>
);

/** README loop: the flow scene alone, ending on a clean cut back to its start. */
export const LOOP_FRAMES = s(11);
export const Loop: React.FC = () => (
  <Scene duration={LOOP_FRAMES} fadeIn={10} fadeOut={10}>
    <Flow />
  </Scene>
);
