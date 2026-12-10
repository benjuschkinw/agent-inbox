/**
 * Logo geometry for every brand direction. Single source for all logo outputs: the React <Mark> draws
 * these shapes in the video and stills, and `logoSvg()` writes the standalone SVG files
 * (render.mjs imports this file directly).
 *
 * New marks are drawn on a 24-unit grid. Each has a display cut and a `small` cut (16/32 px favicons):
 * heavier strokes, larger accent, same idea.
 */
export type MarkId = "classic" | "signal" | "post" | "mono";

export interface Accent {
  kind: "circle" | "rect" | "path";
  // circle: cx, cy, r · rect: x, y, w, h, rx · path: d (a filled shape)
  d?: string;
  cx?: number;
  cy?: number;
  r?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  /** rect only: rotation in degrees around the rect's centre. */
  rotate?: number;
  rx?: number;
}

export interface MarkCut {
  stroke: number;
  paths: string[];
  accent?: Accent;
}

export interface MarkDef {
  grid: number;
  caps: "round" | "square";
  joins: "round" | "miter";
  display: MarkCut;
  small: MarkCut;
}

export const MARKS: Record<MarkId, MarkDef> = {
  // The launch mark (PR #8): inbox tray plus a floating `›_`.
  classic: {
    grid: 64,
    caps: "round",
    joins: "round",
    display: {
      stroke: 4.5,
      paths: [
        "M8 31 H21 L24.5 37 H39.5 L43 31 H56 V45 A8 8 0 0 1 48 53 H16 A8 8 0 0 1 8 45 Z",
        "M21.5 11 L30.5 18 L21.5 25",
        "M34.5 25 H42.5",
      ],
    },
    small: { stroke: 6, paths: ["M8 31 H21 L24.5 37 H39.5 L43 31 H56 V45 A8 8 0 0 1 48 53 H16 A8 8 0 0 1 8 45 Z", "M21.5 11 L30.5 18 L21.5 25"] },
  },
  // Signal: the inbox tray (front with its notch, back edge in perspective) holding one amber card that sits
  // IN the tray: the front lip hides its lower edge, which follows the notch. The question waiting for you.
  // Chosen by blind reading tests ("incoming message in tray", craft 9/10). Card edges keep an even gap to
  // the strokes; all corners share one radius language (round joins, 1.75/2 bottom radius).
  signal: {
    grid: 24,
    caps: "round",
    joins: "round",
    display: {
      stroke: 2,
      paths: [
        "M3 12.25 H8 L9.5 14.75 H14.5 L16 12.25 H21 V17.5 A1.75 1.75 0 0 1 19.25 19.25 H4.75 A1.75 1.75 0 0 1 3 17.5 Z",
        "M3 12.25 L5.5 4.75 H18.5 L21 12.25",
      ],
      accent: { kind: "path", d: "M8.6 7.4 Q8.6 6.6 9.4 6.6 H14.6 Q15.4 6.6 15.4 7.4 V10.3 L14.1 12.6 H9.9 L8.6 10.3 Z" },
    },
    small: {
      stroke: 2.6,
      paths: [
        "M2.75 12.5 H7.75 L9.25 15 H14.75 L16.25 12.5 H21.25 V17.75 A2 2 0 0 1 19.25 19.75 H4.75 A2 2 0 0 1 2.75 17.75 Z",
        "M2.75 12.5 L5.25 4.5 H18.75 L21.25 12.5",
      ],
      accent: { kind: "path", d: "M8.3 7.1 Q8.3 6.4 9 6.4 H15 Q15.7 6.4 15.7 7.1 V10 L14.1 12.6 H9.9 L8.3 10 Z" },
    },
  },
  // Post: an open tray holding the prompt: `›` and the cursor (accent) sit inside it, one picture.
  // Caret and cursor share a baseline; the pair is centred optically in the tray's mouth.
  post: {
    grid: 24,
    caps: "round",
    joins: "round",
    display: {
      stroke: 2,
      paths: ["M4 5 V15.5 A4 4 0 0 0 8 19.5 H16 A4 4 0 0 0 20 15.5 V5", "M8 8 L12 11 L8 14"],
      accent: { kind: "rect", x: 13, y: 12.9, w: 4, h: 2.2, rx: 0.5 },
    },
    small: {
      stroke: 2.75,
      paths: ["M3.75 4.5 V15.5 A3.75 3.75 0 0 0 7.5 19.25 H16.5 A3.75 3.75 0 0 0 20.25 15.5 V4.5", "M7.75 7.5 L12.25 11 L7.75 14.5"],
      accent: { kind: "rect", x: 13, y: 12.25, w: 4.75, h: 3, rx: 0.5 },
    },
  },
  // Mono: square brackets holding one dot, `[•]`. Square caps, mitred corners, nothing curved but the dot.
  mono: {
    grid: 24,
    caps: "square",
    joins: "miter",
    display: {
      stroke: 2.5,
      paths: ["M8.75 4.25 H4.75 V19.75 H8.75", "M15.25 4.25 H19.25 V19.75 H15.25"],
      accent: { kind: "circle", cx: 12, cy: 12, r: 2.6 },
    },
    small: {
      stroke: 3.25,
      paths: ["M9 4 H4.5 V20 H9", "M15 4 H19.5 V20 H15"],
      accent: { kind: "circle", cx: 12, cy: 12, r: 3 },
    },
  },
};

export interface LogoColors {
  fg: string;
  accent: string;
  /** Classic only: gradient stops for the strokes. */
  gradient?: [string, string];
}

/** SVG transform attribute for a rotated rect accent (empty when unrotated). */
export function rectRotate(a: Accent): string {
  if (!a.rotate) return "";
  return ` transform="rotate(${a.rotate} ${a.x! + a.w! / 2} ${a.y! + a.h! / 2})"`;
}

function accentSvg(a: Accent, fill: string): string {
  if (a.kind === "path") return `<path d="${a.d}" fill="${fill}"/>`;
  return a.kind === "circle"
    ? `<circle cx="${a.cx}" cy="${a.cy}" r="${a.r}" fill="${fill}"/>`
    : `<rect x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}" rx="${a.rx ?? 0}" fill="${fill}"${rectRotate(a)}/>`;
}

/** The mark's inner SVG (no <svg> wrapper), in the mark's own grid units. */
export function markInner(id: MarkId, c: LogoColors, small = false): string {
  const m = MARKS[id];
  const cut = small ? m.small : m.display;
  const stroke = c.gradient ? `url(#ai-g)` : c.fg;
  const defs = c.gradient
    ? `<defs><linearGradient id="ai-g" x1="0" y1="0" x2="${m.grid}" y2="${m.grid}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${c.gradient[0]}"/><stop offset="1" stop-color="${c.gradient[1]}"/></linearGradient></defs>`
    : "";
  const paths = cut.paths.map((d) => `<path d="${d}"/>`).join("");
  return `${defs}<g fill="none" stroke="${stroke}" stroke-width="${cut.stroke}" stroke-linecap="${m.caps}" stroke-linejoin="${m.joins}" stroke-miterlimit="10">${paths}</g>${cut.accent ? accentSvg(cut.accent, c.accent) : ""}`;
}

/** Standalone mark SVG (transparent background). */
export function logoSvg(id: MarkId, c: LogoColors, opts: { small?: boolean } = {}): string {
  const g = MARKS[id].grid;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${g} ${g}" width="${g}" height="${g}">${markInner(id, c, opts.small)}</svg>\n`;
}

/**
 * App icon / favicon: full-bleed tile (platforms apply their own mask) unless `radius` (in % of the tile) is set.
 * `content` is the share of the tile the mark's grid occupies (iOS keeps artwork inside the central ~80 %).
 */
export function iconSvg(id: MarkId, c: LogoColors & { bg: string }, opts: { radius?: number; content?: number; small?: boolean } = {}): string {
  const { radius = 0, content = 0.62, small = false } = opts;
  const g = MARKS[id].grid;
  const size = 512;
  const s = (size * content) / g;
  const off = (size - g * s) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${(radius / 100) * size}" fill="${c.bg}"/><g transform="translate(${off} ${off}) scale(${s})">${markInner(id, c, small)}</g></svg>\n`;
}
