# Kestrel Board design ("Magazine")

This is the source of truth for the web UI. The code must match it; when the UI changes, update this file in the same commit.

Page title: **Kestrel Board**. Three pages share one title block: **Live** (a Lichess broadcast game analysed in the browser), **Play** (play the Kestrel bot with an eval bar and feedback on your moves, never the best move) and **Review** (evaluation graph, turning points and "find a better move"). Play always runs Kestrel; Live and Review analyse with Stockfish by default, or Kestrel through the "Analysis engine" setting (`web/src/engine/profiles.ts`).

## Navigation

- The app shell (`app/shell.ts`) owns the title block and the footer and swaps the page content. Hash routing: `#/live` (default), `#/play`, `#/review`; an empty or unknown hash shows Live (`routeFromHash`).
- A text navigation row at the top of the title block, above the kicker: "Live · Play · Review", 14px, weight 600, ink colour, the dots muted. Real `<a href="#/...">` links inside `<nav aria-label="Pages">`; the active page has `aria-current="page"` and a 2px ink rule under it (`border-bottom`, 2px below the text). 16px gap from the nav row to the kicker.
- Pages are created on first visit and kept. Switching away stops the page's engine work: Live keeps its broadcast stream open but stops the engine and leaves the theme alone, and re-analyses the current game when shown again; Play cancels the bot and the evaluator; Review stops its analysis and continues where it stopped.
- The colour mode control stays at the right of the title block on every page. In Winning mode the theme follows the evaluation shown on the current page (Live: the engine; Play: the evaluator; Review: the analysed position on the board). Each page sets the theme from its own evaluation when it is shown.
- Title block per page:
  - Live: as below (kicker from the broadcast, H1 "{White} v {Black}").
  - Play: kicker "Play · Level N", H1 "You v Kestrel" when you have White, "Kestrel v You" when you have Black.
  - Review: kicker "Review", H1 "{White} v {Black}" of the loaded game, or "No game loaded".

## Layout (desktop)

- **Page:** max-width 1200px, centred, padding 40px.
- **Toolbar** (Live only; above the title block, 24px below it to the title): a small status line on the left (13px, muted: stream state and engine state with depth) and the round and game selectors on the right (Inter 13px, 1px ink border, no rounded corners). They wrap under each other on narrow screens.
- **Title block:**
  - Navigation row (see Navigation), then the kicker line: 13px, weight 600, uppercase, letter-spacing 0.12em, accent colour. Content: tour name, the location from the PGN `Site` header when it is a place (not a URL), then `Live` while the round is ongoing and the game unfinished, else the round name. Example: "World Championship 2026 · Geneva · Live".
  - H1: both player names, "{White} v {Black}" (for example "Gukesh D v Javokhir Sindarov"), Space Grotesk 44px, weight 700, line-height 1.05.
  - Colour mode control at the right end of the block, bottom-aligned with the H1.
  - 16px padding, then a 2px rule in the ink colour under the block.
- **56px gap** between the title block and the content. This gap is always larger than any gap between content sections (32px). The rule is enforced by a unit test on `main.css` (`--gap-title` 56px, `--gap-section` 32px, neither redefined in media queries).
- **Content row:** board column on the left, information column on the right, 48px apart.
  - **Board column:** `flex: 1 1 520px; max-width: 600px`. A 12px-wide vertical eval bar sits on the board's left edge with a 10px gap. Bar colours: black part #111318, white part #E4E8EE; White's share is at the bottom and its height is White's win% from the eval (`whiteWinPercent`, mates are 0 or 100). The height change animates for 0.4s (off under reduced motion).
  - **Information column:** `flex: 1 1 380px`, sections stacked with exactly 32px between them (Live: the four below plus "Analysis engine"). Each section starts with a heading (13px, weight 600, uppercase, letter-spacing 0.08em, muted colour) followed by a 10px gap.
- **Footer:** a small muted line on every page: "Chessnut pieces by Alexis Luengas (Apache 2.0) · Play and optional analysis by Kestrel, this project’s Rust engine · Analysis by Stockfish (GPL-3.0, licence) via stockfish.js · Live games from the Lichess broadcast API · Source" with links to stockfishchess.org, the shipped GPL text (`/engine/COPYING.txt`) and the GitHub repository.

### Narrow screens

- Below about 900px wide the information column wraps under the board (both take the full row; the board stays at most 600px wide). The vertical gap between board and information column is 32px.
- At phone width (600px and below) the page padding drops to 16px, the H1 to 32px, the score to 56px and player names and clocks to 20px. The mode control spans the full width with equal buttons; the selectors take the full width. The 56px title gap is unchanged, so 56px > 32px still holds.

## Live: information sections (in order)

1. **Evaluation.** The score from `formatScore` (for example `+0.32`, `#-3`) in Space Grotesk 72px, weight 700, line-height 0.9, letter-spacing -0.04em. Then the verdict sentence (15px, muted): `verdict` + `toMoveSentence`, for example "Slight edge to White. Black to move.". For a finished game the second sentence is the result ("Game over: draw."). Before the first engine output the score shows `0.00` in the muted colour and the verdict "Waiting for the engine.". On a new move the previous eval stays until the engine reports on the new position.
2. **Players.** Two table rows with a 2px ink rule above the first and below the last and a 1px hairline between them. Each row: a 16px colour square (white with a 1px chipEdge border, or #111318 with a 1px chipEdge border), the name in Space Grotesk 24px weight 700, a "WHITE" or "BLACK" label (12px, weight 600, muted), and the clock right-aligned in Space Grotesk 24px. The side to move gets "· TO MOVE" and both its label and clock turn accent colour, weight 700.
   - Clocks show the latest `%clk` per player, formatted `h:mm:ss` from one hour up, else `m:ss` (`-:--` when the PGN has no clock). While the round is live and the result is `*`, the side to move's clock ticks down locally once a second from when the last move was played (Lichess's `thinkTime` on page load, otherwise the moment the move arrived), so reloading or switching games never resets it.
3. **Result prediction.** Heading "Result prediction · Estimate". Three rows: White player (name), Draw, Black player (name). Each row: a 10px colour square, the label, a 12px-high bar on the track colour, and the percentage right-aligned (weight 600). Bar colours: White = white with a 1px chipEdge border, Draw = draw colour, Black = #111318 with a 1px chipEdge border. In v1 the numbers come from `estimateWdl` (derived from the eval curve) and a note under the rows says "Estimated from the engine evaluation."
4. **Moves.** SAN moves wrapping inline at 15px, move numbers muted (numbering follows the start FEN, `41...` when Black moves first), the latest move in the accent colour, weight 700, with `aria-current="true"`.

## Play

Same layout as Live (board column on the left with the eval bar, information column on the right, sections 32px apart), no toolbar. The board is movable for your side only and its orientation follows your side.

1. **Game.**
   - "Side" row: segmented control White / Black / Random. Before your first move a new side starts a new game at once; after that it applies from the next **New game**.
   - "Strength" row: segmented control 1 to 8 (each button at least 44px wide). It applies to the bot's next move straight away and updates the kicker. Default level 4. Levels map to Kestrel settings in `botSettings`: `Skill Level` = level (Kestrel caps its depth at the level below 8 and adds deterministic root noise of up to (5 - level) x 40 cp at levels 1 to 4) with `go depth <level> movetime 1000`; level 8 is `go movetime 1000` at full strength. (The Stockfish mapping, `Skill Level` 0, 2, 5, 8, 11, 14, 17, 20 with movetime 200 to 1000 ms, stays in `botSettings` but Play does not use it.)
   - Buttons: **New game**, **Take back** (undoes your last move and the bot's reply, or only your move while the bot is thinking; disabled before your first move and after the game ends), **Resign** while the game runs, replaced by a **Review this game** link (`#/review`) once it has ended.
   - Row labels: 13px, weight 600, uppercase, letter-spacing 0.08em, muted, 12px gap between rows.
2. **Evaluation.** A "Show evaluation" checkbox (default on, 18px, ink accent), then the same score and verdict as Live. The second sentence is the side to move, or when the game is over the reason and the result: "Checkmate. Game over: White won.", "Stalemate. Game over: draw.", "Threefold repetition. ...", "Fifty-move rule. ...", "Insufficient material. ...", "You resigned. Game over: Black won.". With the evaluation hidden, the score and the eval bar are hidden (the bar keeps its space) and only that sentence shows; Winning mode then shows the `level` theme so the colours do not give the evaluation away.
3. **Feedback** (an `aria-live="polite"` region) on your latest move, from the drop in your win% between the evaluator's score before and after it (`classifyMove`): 20 or more **Blunder**, 10 to under 20 **Mistake**, 5 to under 10 **Inaccuracy**, under 5 **Good move**. The label is Space Grotesk 32px (28px on phones), weight 700; under it one neutral muted sentence (`MOVE_CLASS_SENTENCES`), for example "Your winning chances dropped a lot. Look for what your opponent can do now.". While the scores are not known yet it says "Checking your move...", before your first move "Make a move to get feedback on it.". **Never** the best move, the engine line, arrows or hints about which piece to move.
4. **Moves.** As in Live.

- The bot waits at least 400 ms (`MIN_BOT_DELAY_MS`) from the start of its search before it moves.
- Board: no legal move dots (`movable.showDests` off), no premoves, drawing off, no check highlight. The only highlighted squares are the last move (`kb-last`). The PV the engines send never reaches the DOM (contract test `training-no-hints.test.ts`).
- **Promotion:** a picker under the board ("Promote to" label and a segmented control Queen / Rook / Bishop / Knight, 12px below the board, first button focused). Escape puts the pawn back. The same picker is used in Review.
- When the game ends it is saved as the last game (`localStorage` key `kestrel-board:last-game`, JSON `{ pgn, white, black, result, playerColor, level, finishedAt }`, all access in try/catch). Names in the PGN: "You" and "Kestrel".

## Review

Same layout, no toolbar. The board shows the selected position with the last-move highlight; it is movable only while looking for a better move. While **Engine moves** is On and the move that led to the shown position was not the engine's choice, a green arrow (chessground's `green` brush, #15781B) shows what the engine would have played instead (`ReviewPage.arrowMove`); there is no arrow at the start position or after an engine move. Orientation: your side for a game from Play, White for a pasted PGN.

The left column stacks the board row (eval bar and board) and, 24px under it, **Game history**; the eval bar stays as tall as the board. The information column on the right holds sections 1 to 5.

1. **Engine moves.** A segmented control **On** | **Off** that picks how the game is reviewed (default Off, stored in `localStorage` under `kestrel-board:review-engine-moves` as `on` or `off`), and a muted 12px note: "Off: practise your mistakes yourself. On: green arrows show the engine's best move wherever a different move was played." **Off (practice):** no arrows, except a turning point's engine move after **Show engine move**; each mistake or blunder can be tried again in Find a better move. **On (analysis):** the best-move arrows described above, and Find a better move is off because the arrows give the answers. Turning it on during an exercise goes back to the mistake itself, with its arrow.
2. **Players.** Shown once a game is loaded: the same two rows as Live's Players section (colour square, name, WHITE or BLACK) without clocks. A game from Play names the sides "You" and "Kestrel". The side to move in the shown position gets "· TO MOVE" in the accent colour.
3. **Evaluation.** A progress line (13px, muted, `role="status"`): "Analysing 12 / 80" while positions are analysed (one at a time, fixed depth `ANALYSIS_DEPTH`), then "Analysis complete at depth 14." (`ANALYSIS_DEPTH`: Stockfish 14, Kestrel 10). Under it the graph: inline SVG, full column width, 160px high, track-coloured background, a 1px `--hair` midline at 50%, White's win% as a 2px `--ink` line (it grows while the analysis runs), turning points as 4px-radius `--accent` dots and the current move as a 2px `--accent` vertical line. Clicking anywhere jumps to the nearest move (`xToPly`). The SVG has `role="img"` and an `aria-label`; the game history and the arrow keys are the keyboard path. Under the graph a muted line naming who played the shown move: "After 12... Qxd5 (Kestrel) · -1.20 · Clear advantage to Black." (or "Start position"). Graph strokes and fills fade with the 3s colour fade.
4. **Find a better move.** With Engine moves on, the panel only explains: on a turning point its class is the label and the text reads "Ann played 2. g4. The arrow shows the engine's best move. Turn Engine moves off to practise finding better moves yourself." (elsewhere just the last sentence), with no **Find a better move** button. With Engine moves off: when the shown move is a turning point (Mistake or Blunder), its class is the label and the text reads "Ann played 2. g4. Can you find a better move?", with a **Find a better move** button (after **Show engine move**, hidden otherwise). Pressing it selects the turning point: the board shows the position before the move and the text reads "{name} played 3... Nf6. Find a better move and play it on the board."; play a move on the board. Its position is analysed at the same depth; within 5 win% of the engine's best (`isFoundIt`) shows **Found it** (the move stays on the board), otherwise **Not quite, try again** (the board goes back). Labels use the feedback style. **Show engine move** reveals "Engine move: Nf3" (SAN of the analysis `bestmove`) only when pressed. In this position the board shows no arrow until the move is found or revealed; a miss keeps it hidden so the user can try again. After the reveal the board returns to the position with the engine move as an arrow. Elsewhere: "Go to a mistake or blunder in the game history to try it again."

**Game history** (under the board). Every move of the game as a table in a box between 2px ink rules. The left column stretches to the height of the information column and the box fills the space under the board (at least 240px), so it ends level with the last section on the right (the Analysis engine note); it scrolls when the game is longer, keeping the current move in view, and the header row stays in place. On narrow screens, where the columns stack, the box is 240px high. The header has a 10px colour square and each player's name (12px, muted); then one row per move number (muted number, 1px hairlines between rows) with White's and Black's move. Each move is a button (32px min height): SAN in Space Grotesk 16px, weight 700, then its class once both positions around it are analysed (11px uppercase, muted: Good, Inaccuracy, Mistake, Blunder; "Good" instead of "Good move" because it repeats). The turning points are the moves classified Mistake or Blunder: their SAN is underlined (2px), their label is ink and bold, and they have `aria-pressed` (true while selected in Find a better move). Clicking any move shows the position after it. The current move (or the selected turning point) is in the accent colour with `aria-current`. Each button's `aria-label` reads "3... Nf6 by Bob, Blunder". Left and Right arrow keys step through the game, Home and End jump to the start and the end (not while typing in a text field). When Black moves first the first row leaves White's cell empty. The scrollbar (here and in the PGN box) is thin and square: a `--muted` thumb (`--ink` on hover) on the `--track` colour.

5. **Load a game.** A textarea ("Paste a PGN here", 1px ink border) and a **Load PGN** button; an unreadable PGN shows a muted notice. `#/review` without a pasted game loads the last finished Play game; a game finished later than the shown one replaces it when Review is opened again.

6. **Analysis engine.** See "Analysis engine setting" below.

- Analysis results are cached per engine and game (engine, start FEN and moves) in a module-level `Map`, so returning to a game, or switching back to an engine used before, is instant.

## Analysis engine setting

- The last section of the information column on Live and Review: heading "Analysis engine", a segmented control **Stockfish** | **Kestrel**, and a muted 12px note: "Stockfish is the stronger analyst. Kestrel is this project’s own engine, written in Rust."
- Default Stockfish (more accurate). The choice is stored in `localStorage` under `kestrel-board:analysis-engine` (`lib/settings.ts`, access in try/catch, anything unreadable falls back to Stockfish) and applies to both pages at once: Live restarts the analysis of the current position on the new engine (`LiveApp.setEngine`), Review re-analyses the game at the new engine's depth or takes it from the cache (`ReviewPage.setAnalysisEngine`). The old worker is terminated.
- Play has no such setting: its bot and evaluator are always Kestrel.

## Shared controls

- Segmented controls (`ui/segmented.ts`: side, strength, promotion, analysis engine) look like the colour mode control: 2px ink border and dividers, 13px weight 600 uppercase, at least 44px tall, the pressed button filled with ink. Real `<button>`s with `aria-pressed` in a `role="group"` with an `aria-label`.
- Text buttons (`.button`): the same type and height with a 2px ink border; disabled buttons use the muted colour. The "Review this game" link uses the same style.
- Focus: a 2px accent outline, 2px offset, on every button, link and field.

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

- Chessground, no border radius, 150ms piece animation. Live: view only, white at the bottom. Play and Review: movable (`movable.color` and `dests` from chessops `chessgroundDests`, `events.after`), no destination dots, no premoves; Play turns the board to your side. The user can never draw shapes; only the Review board (`arrows: true`) shows the engine's arrow, through chessground `autoShapes`.
- Coordinates on every board, outside it: files (a to h, lowercase) centred under each column and ranks (1 to 8) centred to the right of each row (`ranksPosition: 'right'`). Inter 11px, weight 600, muted colour. The board column keeps an 18px gutter for them (`--coord-gutter`): the board is that much narrower than its column and has that margin below, and the eval bar stops level with the board. The rules use `.board.cg-wrap` so they outrank chessground's own coordinate CSS. They follow the board when it turns to Black.
- Squares: light #E9EDF2, dark #8FA0B5 (`BOARD_COLORS`), drawn as a CSS conic-gradient checkerboard on `cg-board`.
- Last move: light squares #BFD0FF, dark squares #7D9BF0. These are opaque, so chessground's own translucent `last-move` overlay is switched off; instead the two squares get `highlight.custom` classes `kb-last--light` or `kb-last--dark`, computed from the square key (a1 is dark), and the CSS paints the matching colour.
- The board is `@lichess-org/chessground` 10 (the maintained successor of the deprecated `chessground` package). Only `chessground.base.css` is imported. The cburnett piece set and the brown board CSS are not shipped (checked: the built `dist/` has no cburnett data URIs).

## Fonts

- Space Grotesk (500, 700) for headings, numbers and clocks; Inter (400, 500, 600) for everything else.
- Self-hosted through `@fontsource/space-grotesk` and `@fontsource/inter`, bundled by Vite. No external font or CDN requests; the only network calls at runtime go to the Lichess API.

## Piece set

Chessnut by Alexis Luengas, Apache 2.0, unmodified, in `web/public/pieces/` (`wK.svg` ... `bP.svg`, with `LICENSE.txt` and `README.md`). `styles/pieces.css` points chessground's pieces at these files, for example `.cg-wrap piece.pawn.white { background-image: url('/pieces/wP.svg') }`.

## Engines

Both engines are WebAssembly in a Web Worker behind the same `EngineAdapter` (UCI over `postMessage`).

### Kestrel

- This project's engine (`engine/`, Rust), compiled to `wasm32-unknown-unknown` with a plain C ABI (`engine/src/wasm.rs`, no bindings generator), about 135KB. `web/scripts/build-kestrel.mjs` (run by `predev`, `pretest` and `prebuild`) builds it with cargo and copies it to `web/public/engine/kestrel.wasm` (gitignored), so the web app needs Rust with the `wasm32-unknown-unknown` target.
- `engine/kestrel.worker.ts` is a module worker bundled by Vite. It fetches the `.wasm` and runs it through `engine/kestrelHost.ts`, which passes UCI lines in and out. The module has no threads: a `go` is searched in short steps (30 to 240 ms, `engine/src/session.rs`), each scheduled with `setTimeout`, so `stop` and `isready` are answered between steps. Single-threaded, so no COOP/COEP headers.
- In V8 it searches about 5 million nodes per second and gives the same `bench` node count as the native build (checked by `tests/unit/engine/kestrelWasm.test.ts`).

### Stockfish

- Stockfish 19 from the `stockfish` npm package (nmrugg/stockfish.js, licence GPL-3.0, compatible with this project), **lite single-threaded** build (`stockfish-19-lite-single.js` + `.wasm`, about 1.9MB).
- `web/scripts/copy-engine.mjs` (run by `predev` and `prebuild`) copies the worker script, its `.wasm` and the GPL text (`COPYING.txt`) to `web/public/engine/`, which is gitignored. The worker loads the `.wasm` from next to itself.
- Single-threaded means no `SharedArrayBuffer`, so the host needs no COOP/COEP headers. `web/vercel.json` sets cache headers, `application/wasm` for the engine, and the `X-Content-Type-Options` and `Referrer-Policy` security headers.

### Who uses which

- Live runs `go infinite` on every new position of the selected game, normalised to White's point of view, on the analysis engine (Stockfish with `Hash` 32, or Kestrel with `Hash` 16).
- Play uses two Kestrel workers: the bot (`Skill Level` and `go depth/movetime`, only its `bestmove` is used) and the evaluator (full strength, `go depth 10`), which feeds the eval bar, the Evaluation block and the feedback. Review uses one worker of the analysis engine at its `ANALYSIS_DEPTH`. The choices live in `engine/profiles.ts` (`PLAY_BOT_ENGINE`, `PLAY_EVALUATOR_ENGINE`, `ANALYSIS_ENGINE_DEFAULT`, `ANALYSIS_DEPTH`).

## Not in scope

No animated backgrounds, ink or paint effects. The 3s colour fade is the only page-level motion (plus the short eval bar height transition and chessground's piece slide, which is turned off under `prefers-reduced-motion: reduce`). No arrows, engine lines or move hints in Play.

## Code map

| File | Implements |
|---|---|
| `web/index.html` | Page shell, `<title>Kestrel Board</title>`, initial `data-theme` and `kb-preload` |
| `web/src/main.ts` | Entry: font and CSS imports, theme, the app shell and the three page factories with their engines |
| `web/src/app/shell.ts` | App shell: title block, footer, hash routing between pages, show and hide of pages |
| `web/src/app/router.ts` | `Route`, `routeFromHash` (unknown falls back to Live), `hashForRoute` |
| `web/src/app/live.ts` | Live mode controller: round and game choice (`?round=`, `?game=`, fallbacks, notices), stream updates through `GameStore`, engine requests, clocks tick, kicker text, status line, `setActive` when hidden |
| `web/src/app/play.ts` | Play controller: game flow, bot and evaluator, feedback, take back, resign, end of game, saving the last game |
| `web/src/app/review.ts` | Review controller: loading games, analysis with progress and cache, game history with move classes, best-move arrows and the Engine moves switch, find a better move, keyboard navigation |
| `web/src/app/follow.ts` | Stream follower with reconnect, exponential backoff and the 60s wait after HTTP 429, reconnect after 90s without data; `withRetry` for the initial requests (permanent 4xx errors are not retried) |
| `web/src/engine/adapter.ts` | `EngineAdapter`: UCI over a Worker from an injected factory, handshake, `analyse` / `search` (`go depth / movetime / nodes`) / `stop`, stop to bestmove to new position race, stale info dropped, `setOption` and `newGame` queued behind a running search and followed by `isready` |
| `web/src/engine/evaluator.ts` | `PositionEvaluator`: fixed-depth evaluation of positions one at a time, cached per FEN (score and best move only) |
| `web/src/engine/profiles.ts` | Engine choice and settings: `EngineKind`, `createEngineWorker`, `botSettings`, `ANALYSIS_DEPTH`, `PLAY_BOT_ENGINE`, `PLAY_EVALUATOR_ENGINE`, `ANALYSIS_ENGINE_DEFAULT` |
| `web/src/engine/kestrel.ts`, `kestrel.worker.ts`, `kestrelHost.ts`, `kestrelUrl.ts` | Kestrel worker factory, the module worker, the WebAssembly host (UCI lines in and out, stepped search) and the `.wasm` URL |
| `web/src/engine/stockfish.ts` | Stockfish worker factory and URL |
| `web/src/lib/settings.ts` | The "Analysis engine" and Review's Engine moves settings in `localStorage` |
| `web/src/ui/engineSetting.ts` | "Analysis engine" section (Live and Review) |
| `web/scripts/copy-engine.mjs` | Copies the Stockfish files into `public/engine/` |
| `web/scripts/build-kestrel.mjs` | Builds Kestrel for `wasm32-unknown-unknown` and copies `kestrel.wasm` into `public/engine/` |
| `web/scripts/install-rust.sh` | Installs a minimal Rust toolchain with the wasm target when missing (Vercel install step) |
| `web/src/ui/view.ts` | Live page layout: toolbar and the four sections (standalone it also renders the title block and footer) |
| `web/src/ui/titleBlock.ts` | Title block: navigation row, kicker, H1, colour mode control |
| `web/src/ui/playView.ts` | Play page layout: Game, Evaluation, Feedback, Moves |
| `web/src/ui/reviewView.ts` | Review page layout: board with the game history under it; engine moves switch, players, graph, finder, PGN box |
| `web/src/ui/evalGraph.ts` | Review evaluation graph (SVG) |
| `web/src/ui/segmented.ts` | Segmented control (side, strength, promotion) |
| `web/src/ui/promotion.ts` | Promotion picker |
| `web/src/ui/dom.ts` | DOM helpers, text buttons and the footer |
| `web/src/ui/board.ts` | Chessground wrapper (view only or movable) and the light/dark last-move highlight |
| `web/src/ui/evalBar.ts` | Eval bar and its height from win% |
| `web/src/ui/clock.ts` | Clock formatting and local ticking (live rounds only) |
| `web/src/ui/moves.ts` | Moves list rendering (Live and Play) |
| `web/src/ui/modeControl.ts` | Colour mode segmented control |
| `web/src/ui/theme.ts` | `ThemeController`: mode, persistence, `ThemeStabilizer`, `data-theme` on `<html>` |
| `web/src/ui/themeCss.ts` | CSS variables generated from `THEMES`, `BOARD_COLORS` and `BAR_COLORS` |
| `web/src/styles/main.css` | Layout, typography, fade, reduced motion, board colours, responsive rules |
| `web/src/styles/pieces.css` | Chessnut piece images for chessground |
| `web/src/lib/` | Eval maths, UCI parsing and command builders, themes and verdicts (pure, contract tested) |
| `web/src/lib/classify.ts` | Move classes from the win% drop, `isFoundIt`, labels and neutral sentences (contract tested) |
| `web/src/lib/game.ts` | `ChessGame` on chessops: legal moves, SAN, undo, end of game including threefold repetition, PGN export |
| `web/src/lib/savedGame.ts` | Last finished game in `localStorage` |
| `web/src/lib/graph.ts` | Graph geometry: ply to x, click to ply, win% to y, line path |
| `web/src/live/` | Lichess broadcast client, PGN parsing, stream splitting, `GameStore` |
| `web/vercel.json` | Static Vercel config (root `web`, framework vite, output `dist`, cache and security headers) |
