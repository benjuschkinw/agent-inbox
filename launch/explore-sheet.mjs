// Builds the brand comparison sheet (out/explore/brand-exploration.png) from the per-brand PNGs that
// `node render.mjs explore` wrote. Plain HTML, captured by headless Chrome at device scale 1.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { BRANDS } from "./src/brands.ts";

const ex = path.resolve(process.argv[2]);
const NOTES = {
  classic: "Today (PR #8), for reference: indigo→violet gradient with glow, tray plus a floating ›_.",
  signal: "Near-black and paper white; an inbox tray with one amber card inside it, the question waiting for you. Inter Tight.",
  post: "Paper, ink and postal yellow; an open tray holding the prompt: › and a yellow cursor inside it. Geist.",
  mono: "Pure black and white, strict geometry: [•], a question held in brackets; colour only on the dot. Geist Mono.",
};
const W = 2400;
const SEC = 880;
const ids = ["classic", "signal", "post", "mono"];
const img = (id, f, w, h, extra = "") => `<img src="${id}/${f}" width="${w}"${h ? ` height="${h}"` : ""} style="display:block;${extra}">`;
const sw = (c, n) => `<div class="sw"><i style="background:${c}"></i><span>${n} ${c}</span></div>`;

const section = (id) => {
  const b = BRANDS[id];
  const tileBg = b.bg;
  const alt = existsSync(path.join(ex, id, "icon-180-alt.png"));
  return `<section>
  <div class="meta">
    <h2>${b.label}</h2><p>${NOTES[id]}</p>
    <div class="sws">${sw(b.bg, "bg")}${sw(b.fg, "fg")}${sw(b.accent, "accent")}${b.gradient ? sw(b.gradient[1], "to") : ""}</div>
  </div>
  <div class="row">
    <figure><div class="tile" style="background:${tileBg};padding:22px">${img(id, "mark-512.png", 256, 256)}</div><figcaption>mark · 512 (shown at 50 %)</figcaption></figure>
    <figure><div class="tile sizes" style="background:${tileBg}">${img(id, "mark-64.png", 64, 64)}${img(id, "mark-32.png", 32, 32)}${img(id, "mark-16.png", 16, 16)}</div><figcaption>64 · 32 · 16 px, 1:1 (32/16 = small cut)</figcaption></figure>
    <figure><div class="tile flat">${img(id, "flat-light.png", 64, 64)}<div style="background:#111;padding:10px;border-radius:10px">${img(id, "flat-dark.png", 64, 64)}</div></div><figcaption>one flat colour</figcaption></figure>
    <figure>${img(id, "lockup.png", 480, 160, "border-radius:14px")}<div style="height:10px"></div>${img(id, "lockup-invert.png", 480, 160, "border-radius:14px;box-shadow:0 0 0 1px #d6d6d2")}<figcaption>wordmark · brand bg / inverted</figcaption></figure>
    <figure><div class="icons"><div class="pg light">${img(id, "icon-180.png", 120, 120, "border-radius:22.37%")}${alt ? img(id, "icon-180-alt.png", 120, 120, "border-radius:22.37%") : ""}</div><div class="pg dark">${img(id, "icon-180.png", 120, 120, "border-radius:22.37%")}${alt ? img(id, "icon-180-alt.png", 120, 120, "border-radius:22.37%") : ""}</div></div>
      <div class="tabs"><div class="tab l">${img(id, "favicon-16.png", 16, 16)}<span>Agent Inbox</span></div><div class="tab d">${img(id, "favicon-16.png", 16, 16)}<span>Agent Inbox</span></div>${img(id, "favicon-32.png", 32, 32)}</div>
      <figcaption>app icon 180 (shown 120, iOS mask) on light / dark · favicon 16 in tabs · 32</figcaption></figure>
  </div>
  <div class="row">
    <figure>${img(id, "endcard.png", 640, 360, "border-radius:12px;box-shadow:0 0 0 1px #d6d6d2")}<figcaption>video end card (last frame, 16:9)</figcaption></figure>
    <figure>${img(id, "social.png", 640, 320, "border-radius:12px;box-shadow:0 0 0 1px #d6d6d2")}<figcaption>social preview 1280×640</figcaption></figure>
  </div>
</section>`;
};

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box} body{margin:0;width:${W}px;background:#efefec;font:15px/1.4 -apple-system,system-ui,sans-serif;color:#222}
header{padding:40px 48px 8px} header h1{margin:0;font-size:34px;letter-spacing:-.02em} header p{margin:6px 0 0;color:#666}
section{height:${SEC}px;margin:24px 48px;padding:28px;background:#fff;border-radius:20px;display:grid;grid-template-columns:330px 1fr;grid-template-rows:auto auto;gap:22px 28px}
.meta{grid-row:1 / span 2} h2{margin:0 0 8px;font-size:26px;letter-spacing:-.01em} .meta p{margin:0 0 16px;color:#555}
.sws{display:flex;flex-direction:column;gap:6px} .sw{display:flex;align-items:center;gap:8px;font:13px ui-monospace,Menlo,monospace;color:#444} .sw i{width:22px;height:22px;border-radius:6px;box-shadow:0 0 0 1px rgba(0,0,0,.15)}
.row{display:flex;gap:26px;align-items:flex-start} figure{margin:0} figcaption{margin-top:8px;font-size:12px;color:#777}
.tile{border-radius:14px;box-shadow:0 0 0 1px #d6d6d2} .sizes{display:flex;align-items:center;gap:22px;padding:24px 28px;height:300px} .flat{display:flex;align-items:center;gap:14px;padding:18px;background:#fff;height:300px}
.icons{display:flex;gap:10px} .pg{display:flex;gap:12px;padding:16px;border-radius:14px} .pg.light{background:#f2f2f7} .pg.dark{background:#1c1c1e}
.tabs{display:flex;gap:10px;align-items:center;margin-top:10px} .tab{display:flex;gap:8px;align-items:center;padding:8px 12px;border-radius:9px;font-size:12px} .tab.l{background:#e4e4e1;color:#222} .tab.d{background:#2a2a2a;color:#ddd}
</style></head><body><header><h1>Agent Inbox · brand exploration</h1><p>Three directions, monochrome first: no gradients, no glow. Every image below is rendered from launch/src (brands.ts, logo.ts).</p></header>
${ids.map(section).join("\n")}</body></html>`;

const tmp = mkdtempSync(path.join(os.tmpdir(), "sheet-"));
const page = path.join(ex, "sheet.html");
writeFileSync(page, html);
const height = 120 + ids.length * (SEC + 24) + 40;
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
execFileSync(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--allow-file-access-from-files", `--user-data-dir=${tmp}`, "--force-device-scale-factor=1", `--window-size=${W},${height}`, `--screenshot=${path.join(ex, "brand-exploration.png")}`, `file://${page}`], { stdio: "ignore" });
rmSync(tmp, { recursive: true, force: true });
rmSync(page);
console.log("✓ out/explore/brand-exploration.png");
