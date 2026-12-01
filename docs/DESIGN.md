# Kestrel Board design ("Magazine")

This is the source of truth for the web UI. The code must match it; when the UI changes, update this file in the same commit.

Page title: **Kestrel Board**. v1 is live mode: a Lichess broadcast game analysed in the browser by Stockfish.

## Layout (desktop)

- **Page:** max-width 1200px, centred, padding 40px.
- **Toolbar** (above the title block, 24px below it to the title): a small status line on the left (13px, muted: stream state and engine state with depth) and the round and game selectors on the right (Inter 13px, 1px ink border, no rounded corners). They wrap under each other on narrow screens.
- **Title block:**
  - Kicker line: 13px, weight 600, uppercase, letter-spacing 0.12em, accent colour. Content: tour name, the location from the PGN `Site` header when it is a place (not a URL), then `Live` while the round is ongoing and the game unfinished, else the round name. Example: "World Championship 2026 · Geneva · Live".
  - H1: both player names, "{White} v {Black}" (for example "Gukesh D v Javokhir Sindarov"), Space Grotesk 44px, weight 700, line-height 1.05.
  - Colour mode control at the right end of the block, bottom-aligned with the H1.
  - 16px padding, then a 2px rule in the ink colour under the block.
- **56px gap** between the title block and the content. This gap is always larger than any gap between content sections (32px). The rule is enforced by a unit test on `main.css` (`--gap-title` 56px, `--gap-section` 32px, neither redefined in media queries).
- **Content row:** board column on the left, information column on the right, 48px apart.
  - **Board column:** `flex: 1 1 520px; max-width: 600px`. A 12px-wide vertical eval bar sits on the board's left edge with a 10px gap. Bar colours: black part #111318, white part #E4E8EE; White's share is at the bottom and its height is White's win% from the eval (`whiteWinPercent`, mates are 0 or 100). The height change animates for 0.4s (off under reduced motion).
  - **Information column:** `flex: 1 1 380px`, four sections stacked with exactly 32px between them. Each section starts with a heading (13px, weight 600, uppercase, letter-spacing 0.08em, muted colour) followed by a 10px gap.
- **Footer:** a small muted line: "Chessnut pieces by Alexis Luengas (Apache 2.0) · Analysis by Stockfish (GPL-3.0, licence) via stockfish.js · Live games from the Lichess broadcast API · Source" with links to stockfishchess.org, the shipped GPL text (`/engine/COPYING.txt`) and the GitHub repository.

### Narrow screens

- Below about 900px wide the information column wraps under the board (both take the full row; the board stays at most 600px wide). The vertical gap between board and information column is 32px.
- At phone width (600px and below) the page padding drops to 16px, the H1 to 32px, the score to 56px and player names and clocks to 20px. The mode control spans the full width with equal buttons; the selectors take the full width. The 56px title gap is unchanged, so 56px > 32px still holds.

## Information sections (in order)

1. **Evaluation.** The score from `formatScore` (for example `+0.32`, `#-3`) in Space Grotesk 72px, weight 700, line-height 0.9, letter-spacing -0.04em. Then the verdict sentence (15px, muted): `verdict` + `toMoveSentence`, for example "Slight edge to White. Black to move.". For a finished game the second sentence is the result ("Game over: draw."). Before the first engine output the score shows `0.00` in the muted colour and the verdict "Waiting for the engine.". On a new move the previous eval stays until the engine reports on the new position.
2. **Players.** Two table rows with a 2px ink rule above the first and below the last and a 1px hairline between them. Each row: a 16px colour square (white with a 1px chipEdge border, or #111318 with a 1px chipEdge border), the name in Space Grotesk 24px weight 700, a "WHITE" or "BLACK" label (12px, weight 600, muted), and the clock right-aligned in Space Grotesk 24px. The side to move gets "· TO MOVE" and both its label and clock turn accent colour, weight 700.
   - Clocks show the latest `%clk` per player, formatted `h:mm:ss` from one hour up, else `m:ss` (`-:--` when the PGN has no clock). While the round is live and the result is `*`, the side to move's clock ticks down locally once a second, restarting from the broadcast value on every update.
3. **Result prediction.** Heading "Result prediction · Estimate". Three rows: White player (name), Draw, Black player (name). Each row: a 10px colour square, the label, a 12px-high bar on the track colour, and the percentage right-aligned (weight 600). Bar colours: White = white with a 1px chipEdge border, Draw = draw colour, Black = #111318 with a 1px chipEdge border. In v1 the numbers come from `estimateWdl` (derived from the eval curve) and a note under the rows says "Estimated from the engine evaluation."
4. **Moves.** SAN moves wrapping inline at 15px, move numbers muted (numbering follows the start FEN, `41...` when Black moves first), the latest move in the accent colour, weight 700, with `aria-current="true"`.

## Colour modes and themes

Three themes, `white`, `level` and `black`, with the exact colours in `THEMES` (`web/src/lib/theme.ts`):

| Token | CSS variable | white | level | black |
|---|---|---|---|---|
| bg | `--bg` | #FFFFFF | #C2C6CC | #0B0C0F |
| ink | `--ink` | #111318 | #111318 | #F4F5F7 |
| muted | `--muted` | #5B6270 | #3A3F47 | #A3AAB6 |
| hair | `--hair` | #D5DBE3 | #A6ABB3 | #2E323A |
| track | `--track` | #EEF1F5 | #ADB2BA | #1E2128 |
| chipEdge | `--chip-edge` | #111318 | #111318 | #F4F5F7 |
| accent | `--accent` | #2457FF | #1238C4 | #7FA2FF |
| draw | `--draw` | #ADB2BA | #7C818A | #C2C6CC |

- The variables are generated from `THEMES` at startup (`ui/themeCss.ts`, injected as `<style id="kb-theme-vars">`), one `:root[data-theme='...']` rule per theme, so CSS and TypeScript cannot drift. A unit test also checks the generated CSS against `THEMES` and that `main.css` hard-codes no theme colour.
- The theme is switched by the `data-theme` attribute on `<html>`.
- **Fade:** every colour change (background, text, rules, borders, colour squares, bars) fades over 3 seconds with `ease`: `transition: background-color 3s ease, color 3s ease, border-color 3s ease` on the root and all descendants. Chessground's board elements (`.cg-wrap` and everything inside: squares, highlights, pieces) are excluded so last-move highlights are instant. Under `prefers-reduced-motion: reduce` all transitions are off and colours switch instantly. During the first render (`html.kb-preload`, removed after two animation frames) transitions are off too, so the page does not fade in on load.
- **Colour mode control:** a segmented control with "Light", "Dark", "Winning": 13px, weight 600, uppercase, letter-spacing 0.08em, 2px ink border (2px ink dividers between buttons), each button at least 44px tall, the selected one filled with the ink colour and its text in the background colour. Real `<button>` elements with `aria-pressed`, inside a `role="group"` with `aria-label="Colour mode"`.
  - Light: always the white theme. Dark: always the black theme. Winning: the theme follows the eval (`themeForScore`: White-POV cp >= +50 is `white`, <= -50 is `black`, otherwise `level`; mate scores map to the winning side's theme). Before any eval, Winning shows `level`.
  - Switching mode uses the same 3s fade. The mode only changes colours.
  - Default Winning. The choice is stored in `localStorage` under `kestrel-board:color-mode` (`loadColorMode` / `saveColorMode`); access to `window.localStorage` itself is wrapped in try/catch and anything unreadable falls back to Winning.
- **Anti-flicker:** in Winning mode a new theme is adopted only once it has held for one more completed search depth or about 1 second (`ThemeStabilizer`). Every exact engine info calls `update` with its depth; a 1-second timer re-checks with the last candidate so the time hold works when engine output stops. Mode changes and new games call `force` and switch at once.

## Board

- Chessground, view only, white at the bottom, no coordinates, no border radius, 150ms piece animation.
- Squares: light #E9EDF2, dark #8FA0B5 (`BOARD_COLORS`), drawn as a CSS conic-gradient checkerboard on `cg-board`.
- Last move: light squares #BFD0FF, dark squares #7D9BF0. These are opaque, so chessground's own translucent `last-move` overlay is switched off; instead the two squares get `highlight.custom` classes `kb-last--light` or `kb-last--dark`, computed from the square key (a1 is dark), and the CSS paints the matching colour.
- The board is `@lichess-org/chessground` 10 (the maintained successor of the deprecated `chessground` package). Only `chessground.base.css` is imported. The cburnett piece set and the brown board CSS are not shipped (checked: the built `dist/` has no cburnett data URIs).

## Fonts

- Space Grotesk (500, 700) for headings, numbers and clocks; Inter (400, 500, 600) for everything else.
- Self-hosted through `@fontsource/space-grotesk` and `@fontsource/inter`, bundled by Vite. No external font or CDN requests; the only network calls at runtime go to the Lichess API.

## Piece set

Chessnut by Alexis Luengas, Apache 2.0, unmodified, in `web/public/pieces/` (`wK.svg` ... `bP.svg`, with `LICENSE.txt` and `README.md`). `styles/pieces.css` points chessground's pieces at these files, for example `.cg-wrap piece.pawn.white { background-image: url('/pieces/wP.svg') }`.

## Engine

- Stockfish 19 from the `stockfish` npm package (nmrugg/stockfish.js, licence GPL-3.0, compatible with this project), **lite single-threaded** build (`stockfish-19-lite-single.js` + `.wasm`, about 1.9MB).
- `web/scripts/copy-engine.mjs` (run by `predev` and `prebuild`) copies the worker script, its `.wasm` and the GPL text (`COPYING.txt`) to `web/public/engine/`, which is gitignored. The worker loads the `.wasm` from next to itself.
- Single-threaded means no `SharedArrayBuffer`, so the host needs no COOP/COEP headers. `web/vercel.json` sets cache headers, `application/wasm` for the engine, and the `X-Content-Type-Options` and `Referrer-Policy` security headers.
- The engine runs `go infinite` on every new position of the selected game, normalised to White's point of view.

## Not in scope

No animated backgrounds, ink or paint effects. The 3s colour fade is the only page-level motion (plus the short eval bar height transition and chessground's piece slide, which is turned off under `prefers-reduced-motion: reduce`).

## Code map

| File | Implements |
|---|---|
| `web/index.html` | Page shell, `<title>Kestrel Board</title>`, initial `data-theme` and `kb-preload` |
| `web/src/main.ts` | Entry: font and CSS imports, wiring of view, theme, engine, Lichess client and app |
| `web/src/app/live.ts` | Live mode controller: round and game choice (`?round=`, `?game=`, fallbacks, notices), stream updates through `GameStore`, engine requests, clocks tick, kicker text, status line |
| `web/src/app/follow.ts` | Stream follower with reconnect, exponential backoff and the 60s wait after HTTP 429, reconnect after 90s without data; `withRetry` for the initial requests (permanent 4xx errors are not retried) |
| `web/src/engine/adapter.ts` | `EngineAdapter`: UCI over a Worker from an injected factory, handshake, `analyse` / `stop`, stop to bestmove to new position race, stale info dropped |
| `web/src/engine/stockfish.ts` | Stockfish worker factory and URL |
| `web/scripts/copy-engine.mjs` | Copies the Stockfish files into `public/engine/` |
| `web/src/ui/view.ts` | Page layout and rendering of title block, toolbar, the four sections and footer |
| `web/src/ui/board.ts` | Chessground wrapper and the light/dark last-move highlight |
| `web/src/ui/evalBar.ts` | Eval bar and its height from win% |
| `web/src/ui/clock.ts` | Clock formatting and local ticking (live rounds only) |
| `web/src/ui/moves.ts` | Moves list rendering |
| `web/src/ui/modeControl.ts` | Colour mode segmented control |
| `web/src/ui/theme.ts` | `ThemeController`: mode, persistence, `ThemeStabilizer`, `data-theme` on `<html>` |
| `web/src/ui/themeCss.ts` | CSS variables generated from `THEMES`, `BOARD_COLORS` and `BAR_COLORS` |
| `web/src/styles/main.css` | Layout, typography, fade, reduced motion, board colours, responsive rules |
| `web/src/styles/pieces.css` | Chessnut piece images for chessground |
| `web/src/lib/` | Eval maths, UCI parsing and command builders, themes and verdicts (pure, contract tested) |
| `web/src/live/` | Lichess broadcast client, PGN parsing, stream splitting, `GameStore` |
| `web/vercel.json` | Static Vercel config (root `web`, framework vite, output `dist`, cache and security headers) |
