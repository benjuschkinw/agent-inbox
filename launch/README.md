# Launch assets

The launch video, the logo and every still image of Agent Inbox come from one [Remotion](https://www.remotion.dev)
project: the same React components render the MP4s and the PNGs, so the mark, colours and type stay identical
everywhere.

```bash
cd launch
npm install
npm run studio          # preview and scrub in the browser
node render.mjs         # everything into out/
node render.mjs stills  # logo files, app icons, favicon, social preview, OG image
node render.mjs video   # launch-16x9.mp4, launch-9x16.mp4 (1080p, 60 fps, 35 s)
node render.mjs loop    # launch-loop.mp4 and launch.gif for the README
node render.mjs frames  # spot-check frames into out/frames/ (not committed)
```

Rendering needs `ffmpeg` on the PATH (GIF and favicon conversion); Remotion downloads its own headless Chrome.

## What is where

| Path | What |
| --- | --- |
| `src/logo.ts` | The mark (inbox tray + `›_` prompt): path data and `logoSvg()` for the standalone SVG files |
| `src/theme.ts` | Colours, accent gradient, easing, fonts (Inter and JetBrains Mono via `@remotion/google-fonts`) |
| `src/ui.tsx` | Shared pieces: backdrop, glow, phone frame (drawn here, generic), terminal, tap ring |
| `src/scenes/` | Cold open, problem, logo reveal, the `ask` flow, feature cuts, end card |
| `src/Launch.tsx` | Scene timing (35 s at 60 fps) and the README loop |
| `src/Stills.tsx` | Social card, app icon and mark stills |
| `public/ui/` | Screenshots of the **real** inbox UI (see below) |
| `out/` | Rendered outputs |

### Outputs in `out/`

- `launch-16x9.mp4`, `launch-9x16.mp4`, `launch-loop.mp4`, `launch.gif`
- `social-preview.png` (1280×640, for GitHub's social preview), `og.png` (1200×630)
- `logo.svg` (gradient), `logo-mono.svg` (light on dark), `logo-mono-dark.svg` (dark on light), `logo-icon.svg`,
  `logo.png` (1024 px, transparent)
- `icon-180.png`, `icon-192.png`, `icon-512.png` (full-bleed app icons; platforms apply their own mask),
  `favicon.svg`, `favicon-32.png`, `favicon-48.png`, `favicon.ico`

The Worker still draws its own PWA icon in `src/pwa.ts` (generated at runtime so the Worker ships no binary asset).
These icon files are ready if that changes.

## The UI screenshots are real

`public/ui/*.png` are the Worker's own HTML, not redrawn: a throwaway Vitest test in the main project seeds fictive demo
data (one `ask` from `codex`, a few `report_status` jobs), writes `/inbox`, `/inbox?tab=laeuft` and the page after
answering to HTML with `toMatchFileSnapshot`, and headless Chrome captures them at 2x in dark mode inside a 390 px wide
iframe. The only edits: the selected-option state adds the `checked` attribute to the first radio button, and the footer
of `sent.png` ("Notifications are not set up on the server", true only in the test environment) is masked.

## Licences

- **Remotion** is free for individuals, for-profit organisations with up to three employees and non-profits (also
  for commercial videos); larger companies need a company licence. See `node_modules/remotion/LICENSE.md` or
  [remotion.dev/license](https://www.remotion.dev/license). This project is made by an individual.
- **Inter** and **JetBrains Mono**: SIL Open Font License 1.1.
- No music, no stock footage, no third-party logos. The phone frame is drawn here and resembles no specific device.
