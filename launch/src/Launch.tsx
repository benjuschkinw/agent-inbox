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
  { name: "cold-open", from: 0, dur: s(2.5), el: <ColdOpen />, fadeIn: 0 },
  // the grid cuts away and its amber signals carry straight on into the reveal
  { name: "problem", from: s(2.5), dur: s(3.5), el: <Problem />, fadeOut: 0 },
  { name: "reveal", from: s(6), dur: s(3), el: <Reveal />, fadeIn: 0 },
  { name: "flow", from: s(9), dur: s(11), el: <Flow /> },
  { name: "features", from: s(20), dur: CUT * 5, el: <Features />, fadeIn: 0, fadeOut: 0 },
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
