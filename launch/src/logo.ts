/**
 * The Agent Inbox mark: an inbox tray holding a prompt caret and cursor (`›_`).
 * Single source for every logo output: the React component draws these paths in the video and
 * stills, and `logoSvg()` writes the standalone SVG files (render.mjs imports this file directly).
 */
export const MARK = {
  size: 64,
  stroke: 4.5,
  tray: "M8 31 H21 L24.5 37 H39.5 L43 31 H56 V45 A8 8 0 0 1 48 53 H16 A8 8 0 0 1 8 45 Z",
  caret: "M21.5 11 L30.5 18 L21.5 25",
  cursor: "M34.5 25 H42.5",
  from: "#5b6cff",
  to: "#b18cff",
  iconBg: "#0b0d14",
} as const;

export type LogoVariant = "gradient" | "mono" | "icon";

/** Standalone SVG markup. `icon` is a full-bleed app icon (platforms apply their own mask) unless `radius` is set. */
export function logoSvg(variant: LogoVariant, opts: { color?: string; radius?: number; scale?: number } = {}): string {
  const { color = "#f4f5f8", radius = 0, scale = 0.6 } = opts;
  const stroke = variant === "mono" ? color : "url(#ai-g)";
  const mark = `<g fill="none" stroke="${stroke}" stroke-width="${MARK.stroke}" stroke-linecap="round" stroke-linejoin="round"><path d="${MARK.tray}"/><path d="${MARK.caret}"/><path d="${MARK.cursor}"/></g>`;
  const grad = `<linearGradient id="ai-g" x1="8" y1="8" x2="56" y2="56" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${MARK.from}"/><stop offset="1" stop-color="${MARK.to}"/></linearGradient>`;
  if (variant !== "icon") {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">${variant === "gradient" ? `<defs>${grad}</defs>` : ""}${mark}</svg>\n`;
  }
  const glow = `<radialGradient id="ai-glow" cx="50%" cy="42%" r="62%"><stop offset="0" stop-color="${MARK.from}" stop-opacity=".38"/><stop offset="1" stop-color="${MARK.from}" stop-opacity="0"/></radialGradient>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><defs>${grad}${glow}</defs><rect width="64" height="64" rx="${radius}" fill="${MARK.iconBg}"/><rect width="64" height="64" rx="${radius}" fill="url(#ai-glow)"/><g transform="translate(32 32) scale(${scale}) translate(-32 -32)">${mark}</g></svg>\n`;
}
