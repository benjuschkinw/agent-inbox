// Renders every launch asset from the one Remotion source in src/.
//   node render.mjs            everything
//   node render.mjs stills     logo files, icons, social cards
//   node render.mjs video      16:9 + 9:16 MP4s
//   node render.mjs loop       README loop (MP4 + GIF)
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import { renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import { logoSvg } from "./src/logo.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "out");
mkdirSync(out, { recursive: true });
const want = new Set(process.argv.slice(2).filter((a) => !/^[\d,]+$/.test(a)));
const all = want.size === 0;
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...args], { stdio: "inherit" });

const serveUrl = await bundle({ entryPoint: path.join(here, "src/index.ts") });
const comp = (id, inputProps = {}) => selectComposition({ serveUrl, id, inputProps });
const still = async (id, file, inputProps = {}, size) => {
  const composition = await comp(id, inputProps);
  if (size) Object.assign(composition, { width: size, height: size });
  await renderStill({ serveUrl, composition, output: path.join(out, file), inputProps, imageFormat: "png" });
  console.log("✓", file);
};
const video = async (id, file, extra = {}) => {
  const composition = await comp(id);
  await renderMedia({ serveUrl, composition, codec: "h264", crf: 22, pixelFormat: "yuv420p", outputLocation: path.join(out, file), ...extra });
  console.log("✓", file);
};

if (all || want.has("stills")) {
  writeFileSync(path.join(out, "logo.svg"), logoSvg("gradient"));
  writeFileSync(path.join(out, "logo-mono.svg"), logoSvg("mono", { color: "#f4f5f8" }));
  writeFileSync(path.join(out, "logo-mono-dark.svg"), logoSvg("mono", { color: "#0b0d14" }));
  writeFileSync(path.join(out, "logo-icon.svg"), logoSvg("icon"));
  writeFileSync(path.join(out, "favicon.svg"), logoSvg("icon", { radius: 14, scale: 0.78 }));
  await still("Mark", "logo.png");
  for (const size of [180, 192, 512]) await still("Icon", `icon-${size}.png`, { radius: 0, scale: 0.6 }, size);
  for (const size of [32, 48]) await still("Icon", `favicon-${size}.png`, { radius: 14, scale: 0.78 }, size);
  ffmpeg("-i", path.join(out, "favicon-32.png"), path.join(out, "favicon.ico"));
  await still("SocialPreview", "social-preview.png");
  await still("OG", "og.png");
}

// Spot-check frames for review: node render.mjs frames 90,600,1000
if (want.has("frames")) {
  const list = (process.argv.slice(2).find((a) => /^[\d,]+$/.test(a)) ?? "90,330,560,750,900,1000,1100,1200,1280,1370,1470,1560,1660,1750,1950").split(",").map(Number);
  mkdirSync(path.join(out, "frames"), { recursive: true });
  for (const id of ["Launch16x9", "Launch9x16"]) {
    const composition = await comp(id);
    for (const frame of list) await renderStill({ serveUrl, composition, frame, output: path.join(out, "frames", `${id}-${frame}.png`), scale: 0.5 });
  }
  console.log("✓ frames");
}

if (all || want.has("video")) {
  await video("Launch16x9", "launch-16x9.mp4");
  await video("Launch9x16", "launch-9x16.mp4");
}

if (all || want.has("loop")) {
  await video("Loop", "launch-loop.mp4", { scale: 0.5, crf: 24 });
  const pal = path.join(out, "palette.png");
  const vf = "fps=20,scale=960:-1:flags=lanczos";
  ffmpeg("-i", path.join(out, "launch-loop.mp4"), "-vf", `${vf},palettegen=max_colors=128:stats_mode=diff`, pal);
  ffmpeg("-i", path.join(out, "launch-loop.mp4"), "-i", pal, "-lavfi", `${vf}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`, path.join(out, "launch.gif"));
  rmSync(pal);
  console.log("✓ launch.gif");
}
