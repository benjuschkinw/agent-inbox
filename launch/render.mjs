// Renders every launch asset from the one Remotion source in src/.
//   node render.mjs [--brand=<id>]            everything for one brand (default: ACTIVE_BRAND in src/brands.ts)
//   node render.mjs stills | video | loop      parts of it
//   node render.mjs frames [n,n,…]             spot-check frames into out/frames/ (not committed)
//   node render.mjs explore                    brand exploration: per-brand assets + comparison sheet in out/explore/
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import { openBrowser, renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import { ACTIVE_BRAND, BRANDS } from "./src/brands.ts";
import { iconSvg, logoSvg } from "./src/logo.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const brandArg = args.find((a) => a.startsWith("--brand="))?.slice(8);
const brandId = brandArg ?? ACTIVE_BRAND;
if (!BRANDS[brandId]) throw new Error(`unknown brand ${brandId}`);
const want = new Set(args.filter((a) => !a.startsWith("--") && !/^[\d,]+$/.test(a)));
const all = want.size === 0;
const ffmpeg = (...a) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...a], { stdio: "inherit" });

// Use the installed Chrome if present (no 140 MB headless-shell download per checkout); else Remotion's own.
const SYSTEM_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browserExecutable = existsSync(SYSTEM_CHROME) ? SYSTEM_CHROME : null;
const serveUrl = await bundle({ entryPoint: path.join(here, "src/index.ts") });
// One shared browser for every render: no relaunch and no font re-download per image.
const puppeteerInstance = await openBrowser("chrome", { browserExecutable });

async function still(dir, brand, id, file, props = {}, size) {
  const inputProps = { brand, ...props };
  const composition = await selectComposition({ serveUrl, id, inputProps, browserExecutable, puppeteerInstance });
  if (size) Object.assign(composition, typeof size === "number" ? { width: size, height: size } : size);
  await renderStill({ serveUrl, browserExecutable, puppeteerInstance, composition, output: path.join(dir, file), inputProps, imageFormat: "png" });
}
async function video(dir, brand, id, file, extra = {}) {
  const inputProps = { brand };
  const composition = await selectComposition({ serveUrl, id, inputProps, browserExecutable, puppeteerInstance });
  await renderMedia({ serveUrl, browserExecutable, puppeteerInstance, composition, inputProps, codec: "h264", crf: 22, pixelFormat: "yuv420p", outputLocation: path.join(dir, file), ...extra });
  console.log("✓", file);
}

/** Logo files, app icons, favicon and social cards for one brand. */
async function stills(dir, id) {
  const b = BRANDS[id];
  const tile = { ...b.icon, gradient: b.gradient };
  const onDark = b.light ? b.bg : b.fg;
  const onLight = b.light ? b.fg : b.iconLight?.fg ?? "#111111";
  const fav = { radius: 22, content: 0.8, small: true };
  writeFileSync(path.join(dir, "logo.svg"), logoSvg(b.mark, { fg: b.fg, accent: b.accent, gradient: b.gradient }));
  writeFileSync(path.join(dir, "logo-mono.svg"), logoSvg(b.mark, { fg: onDark, accent: onDark }));
  writeFileSync(path.join(dir, "logo-mono-dark.svg"), logoSvg(b.mark, { fg: onLight, accent: onLight }));
  writeFileSync(path.join(dir, "logo-icon.svg"), iconSvg(b.mark, tile));
  writeFileSync(path.join(dir, "favicon.svg"), iconSvg(b.mark, tile, fav));
  await still(dir, id, "Mark", "logo.png", { small: false, flat: null, onLight: b.light });
  // apple-touch-icon: opaque, full bleed (iOS rounds the corners itself), mark inside the safe area.
  await still(dir, id, "Icon", "apple-touch-icon.png", { radius: 0, content: 0.66, small: false, light: false }, 180);
  // Manifest "any": the rounded tile with transparent corners. "maskable": full bleed, mark inside the 80 % safe circle.
  for (const size of [192, 512]) await still(dir, id, "Icon", `icon-${size}.png`, { radius: 22.37, content: 0.64, small: false, light: false }, size);
  await still(dir, id, "Icon", "icon-maskable-512.png", { radius: 0, content: 0.6, small: false, light: false }, 512);
  for (const size of [32, 48]) await still(dir, id, "Icon", `favicon-${size}.png`, { ...fav, light: false }, size);
  ffmpeg("-i", path.join(dir, "favicon-32.png"), path.join(dir, "favicon.ico"));
  await still(dir, id, "SocialPreview", "social-preview.png");
  await still(dir, id, "OG", "og.png");
  if (id === ACTIVE_BRAND) writeAppIcons(dir, b);
  console.log("✓ stills", id);
}

/** The Worker serves these exact bytes (src/brand-icons.ts, generated; no binary files in src/). */
function writeAppIcons(dir, b) {
  const files = [
    ["/app/apple-touch-icon.png", "apple-touch-icon.png", "image/png"],
    ["/app/icon-192.png", "icon-192.png", "image/png"],
    ["/app/icon-512.png", "icon-512.png", "image/png"],
    ["/app/icon-maskable-512.png", "icon-maskable-512.png", "image/png"],
    ["/app/favicon-32.png", "favicon-32.png", "image/png"],
    ["/app/favicon.svg", "favicon.svg", "image/svg+xml"],
    ["/app/favicon.ico", "favicon.ico", "image/x-icon"],
    ["/favicon.ico", "favicon.ico", "image/x-icon"],
  ];
  const rows = files.map(([route, file, type]) => `  ${JSON.stringify(route)}: { type: ${JSON.stringify(type)}, base64: ${JSON.stringify(readFileSync(path.join(dir, file)).toString("base64"))} },`);
  const src = `// Generated by launch/render.mjs from launch/src/brands.ts and logo.ts (brand "${b.id}"). Do not edit by hand:
// change the brand there and run \`node render.mjs stills\` in launch/.

/** Brand colours the app uses outside the icons (manifest theme and background). */
export const BRAND_COLORS = { bg: ${JSON.stringify(b.icon.bg)}, fg: ${JSON.stringify(b.icon.fg)}, accent: ${JSON.stringify(b.icon.accent)} } as const;

/** Public icon routes and their bytes (base64). */
export const ICONS: Record<string, { type: string; base64: string }> = {
${rows.join("\n")}
};
`;
  writeFileSync(path.join(here, "../src/brand-icons.ts"), src);
  console.log("✓ src/brand-icons.ts");
}

const out = path.join(here, "out");
mkdirSync(out, { recursive: true });

if (want.has("explore")) {
  const ex = path.join(out, "explore");
  const ids = ["classic", "signal", "post", "mono"];
  for (const id of ids) {
    const d = path.join(ex, id);
    mkdirSync(d, { recursive: true });
    const b = BRANDS[id];
    for (const s of [512, 64]) await still(d, id, "Mark", `mark-${s}.png`, { small: false, flat: null, onLight: b.light }, s);
    for (const s of [32, 16]) await still(d, id, "Mark", `mark-${s}.png`, { small: true, flat: null, onLight: b.light }, s);
    await still(d, id, "Mark", "flat-dark.png", { small: false, flat: "#f2f2f2", onLight: false }, 128);
    await still(d, id, "Mark", "flat-light.png", { small: false, flat: "#111111", onLight: true }, 128);
    await still(d, id, "Lockup", "lockup.png", { invert: false });
    await still(d, id, "Lockup", "lockup-invert.png", { invert: true });
    await still(d, id, "Icon", "icon-180.png", { radius: 0, content: 0.62, small: false, light: false }, 180);
    if (b.iconLight) await still(d, id, "Icon", "icon-180-alt.png", { radius: 0, content: 0.62, small: false, light: true }, 180);
    await still(d, id, "Icon", "favicon-32.png", { radius: 22, content: 0.8, small: true, light: false }, 32);
    await still(d, id, "Icon", "favicon-16.png", { radius: 22, content: 0.84, small: true, light: false }, 16);
    const end = await selectComposition({ serveUrl, id: "Launch16x9", inputProps: { brand: id }, browserExecutable, puppeteerInstance });
    await renderStill({ serveUrl, browserExecutable, puppeteerInstance, composition: end, frame: end.durationInFrames - 1, output: path.join(d, "endcard.png"), inputProps: { brand: id }, scale: 0.5 });
    await still(d, id, "SocialPreview", "social.png");
    console.log("✓ explore", id);
  }
  // Comparison sheet: plain HTML of the PNGs above, captured by headless Chrome at 1x so 16/32 px stay true.
  execFileSync("node", [path.join(here, "explore-sheet.mjs"), ex], { stdio: "inherit" });
} else {
  if (all || want.has("stills")) await stills(out, brandId);
  if (want.has("frames")) {
    const list = (args.find((a) => /^[\d,]+$/.test(a)) ?? "90,330,560,750,900,1000,1100,1200,1280,1370,1470,1560,1660,1750,1950").split(",").map(Number);
    mkdirSync(path.join(out, "frames"), { recursive: true });
    for (const id of ["Launch16x9", "Launch9x16"]) {
      const composition = await selectComposition({ serveUrl, id, inputProps: { brand: brandId }, browserExecutable, puppeteerInstance });
      for (const frame of list) await renderStill({ serveUrl, browserExecutable, puppeteerInstance, composition, frame, inputProps: { brand: brandId }, output: path.join(out, "frames", `${id}-${frame}.png`), scale: 0.5 });
    }
    console.log("✓ frames");
  }
  if (all || want.has("video")) {
    await video(out, brandId, "Launch16x9", "launch-16x9.mp4");
    await video(out, brandId, "Launch9x16", "launch-9x16.mp4");
  }
  if (all || want.has("loop")) {
    await video(out, brandId, "Loop", "launch-loop.mp4", { scale: 0.5, crf: 24 });
    const pal = path.join(out, "palette.png");
    const vf = "fps=20,scale=960:-1:flags=lanczos";
    ffmpeg("-i", path.join(out, "launch-loop.mp4"), "-vf", `${vf},palettegen=max_colors=128:stats_mode=diff`, pal);
    ffmpeg("-i", path.join(out, "launch-loop.mp4"), "-i", pal, "-lavfi", `${vf}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`, path.join(out, "launch.gif"));
    rmSync(pal);
    console.log("✓ launch.gif");
  }
}

await puppeteerInstance.close({ silent: true });
