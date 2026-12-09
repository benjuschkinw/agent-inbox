import React from "react";
import { Composition, Still } from "remotion";
import { LAUNCH_FRAMES, LOOP_FRAMES, Launch, Loop } from "./Launch";
import { Icon, Mark, SocialCard } from "./Stills";
import { FPS } from "./theme";

export const Root: React.FC = () => (
  <>
    <Composition id="Launch16x9" component={Launch} durationInFrames={LAUNCH_FRAMES} fps={FPS} width={1920} height={1080} />
    <Composition id="Launch9x16" component={Launch} durationInFrames={LAUNCH_FRAMES} fps={FPS} width={1080} height={1920} />
    <Composition id="Loop" component={Loop} durationInFrames={LOOP_FRAMES} fps={FPS} width={1920} height={1080} />
    <Still id="SocialPreview" component={SocialCard} width={1280} height={640} />
    <Still id="OG" component={SocialCard} width={1200} height={630} />
    <Still id="Icon" component={Icon} width={512} height={512} defaultProps={{ radius: 0, scale: 0.6 }} />
    <Still id="Mark" component={Mark} width={1024} height={1024} />
  </>
);
