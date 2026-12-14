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
node render.mjs --brand=signal            # everything in another brand direction (see src/brands.ts)
node render.mjs explore                   # brand exploration: per-brand assets + out/explore/brand-exploration.png
```

Rendering needs `ffmpeg` on the PATH (GIF and favicon conversion). It uses the installed Google Chrome if there is
one, otherwise Remotion downloads its own headless Chrome.

## Brands

All colours, fonts, wordmark settings and the choice of mark live in `src/brands.ts` (plain data, also read by
`render.mjs`); the mark geometry lives in `src/logo.ts`. `ACTIVE_BRAND` (now `signal`) is what ships; `--brand=<id>`
renders another direction. Directions: `classic` (the first launch look), `signal`, `post`, `mono`. The new marks are
drawn on a 24-unit grid and have a heavier `small` cut for 16/32 px.

Signal: near-black `#0d0d0c`, paper white `#f2efe8`, one amber accent `#ff9f0a` (`#e88600` on light backgrounds),
Inter Tight for the wordmark and headlines, Geist Mono for terminal text. The mark is an inbox tray with one
amber card inside it, half hidden by the front lip: the question waiting for you (picked by blind reading tests).

Amber is the film's one signal: the cursor, the dot of every waiting agent, the card those dots fly into when the tray
appears, and one ring wherever a question or an answer lands (the push, a tap, "1 answer sent", the closing lockup).
The app UI (`src/html.ts`) uses the same palette: ink/paper buttons, amber only for the Recommended chip (dark text),
status dots, waiting/urgent badges and the text-field focus halo. Scenes align text to one left margin (the reveal is
centred); all motion uses one easing curve.

`post` is a light brand: its end card and stills are done, but the full video would still need light-mode UI captures
and light terminal panels before it could ship in that direction.

## What is where

| Path | What |
| --- | --- |
| `src/brands.ts` | Brand tokens per direction: colours, fonts, wordmark, mark, icon tiles |
| `src/logo.ts` | Mark geometry for every direction, `logoSvg()` and `iconSvg()` for the standalone files |
| `src/theme.ts` | Resolves the active brand (inputProps `brand`), loads fonts, easing |
| `explore-sheet.mjs` | Builds the brand comparison sheet from the per-brand PNGs |
| `src/ui.tsx` | Shared pieces: backdrop, glow, phone frame (drawn here, generic), terminal, tap ring |
| `src/scenes/` | Cold open, the waiting agents, their signals converging into the tray, the `ask` flow, features, end card |
| `src/Launch.tsx` | Scene timing (35 s at 60 fps) and the README loop |
| `src/Stills.tsx` | Social card, app icon and mark stills |
| `public/ui/` | Screenshots of the **real** inbox UI (see below) |
| `out/` | Rendered outputs |

### Outputs in `out/`

- `launch-16x9.mp4`, `launch-9x16.mp4`, `launch-loop.mp4`, `launch.gif`
- `social-preview.png` (1280×640, for GitHub's social preview), `og.png` (1200×630)
- `logo.svg` (brand colours), `logo-mono.svg` (light on dark), `logo-mono-dark.svg` (dark on light), `logo-icon.svg`,
  `logo.png` (1024 px, transparent)
- `apple-touch-icon.png` (180 px, opaque, full bleed: iOS applies its own mask), `icon-192.png` and `icon-512.png`
  (manifest `any`: rounded tile, transparent corners), `icon-maskable-512.png` (manifest `maskable`: full bleed, mark
  inside the 80 % safe circle), `favicon.svg`, `favicon-32.png`, `favicon-48.png`, `favicon.ico`
- `explore/`: the brand comparison sheet and per-brand assets (`node render.mjs explore`); working material, not committed

`node render.mjs stills` also writes `../src/brand-icons.ts`: the app icons and the brand colours the Worker serves
(`/app/*.png`, `/app/favicon.svg`, `/favicon.ico`, manifest `theme_color`). Commit it together with the outputs.

## The UI screenshots are real

`public/ui/*.png` are the real renderer's HTML, not redrawn, captured by headless Chrome at 2x in dark mode, 390 px wide.
Two sources, both with a fixed clock so ages and the deadline read the same on every capture:

- The `ask` flow (`question.png`, `question-tapped.png`, `sent.png`, `sendbar.png`): a throwaway Vitest test in the main
  project sends three questions through the real `ask` tool (codex's with `deadline` and `if_no_answer`, so the card
  carries the "Due" chip and the "Without an answer" line), answers the checkout question through the real form, simulates pickup by the same chat, and writes `/inbox`
  and the page after answering to HTML with `toMatchFileSnapshot`.
- The feature shots (`running.png`, `jk*.png`, `voice-*.png`): the static demo (`npm run demo`, data in
  `src/demo-fixtures.ts`) with its two "Demo" notes removed.

The only edits: `question-tapped.png` checks the first radio button, `jk*.png` put the keyboard focus class on one card,
`voice-*.png` show the Speak button (it needs a deployment with Workers AI) and type the transcript into the field, and
`running.png` opens the "Runs without you" group. `sendbar.png` is the sticky bar cut from the bottom of the viewport.

## Licences

- **Remotion** is free for individuals, for-profit organisations with up to three employees and non-profits (also
  for commercial videos); larger companies need a company licence. See `node_modules/remotion/LICENSE.md` or
  [remotion.dev/license](https://www.remotion.dev/license). This project is made by an individual.
- **Inter**, **Inter Tight**, **Geist**, **Geist Mono** and **JetBrains Mono**: SIL Open Font License 1.1.
- No music, no stock footage, no third-party logos. The phone frame is drawn here and resembles no specific device.
