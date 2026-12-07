# Testing Kestrel's strength

Every change to Kestrel's search or evaluation in v3 is kept only when a match proves it: an **SPRT** (sequential probability ratio test) against the current best build. This page is the standard; the reasoning behind it is in [research/0-approach.md](research/0-approach.md) (section 1) and [research/1-testing.md](research/1-testing.md). Every result, kept or rejected, goes into [RESULTS.md](RESULTS.md).

These matches are slow and optional: they are not part of `scripts/check-all.sh` or CI.

## Tools

Nothing below is committed. `builds/` and `tools/` are gitignored folders in the repository.

| Tool | Version | Where | Notes |
|---|---|---|---|
| fastchess | 1.8.3-alpha (MIT) | installed with `winget install Disservin.FastChess`, on PATH as `fast-chess` | from https://github.com/Disservin/fastchess. The scripts find `fastchess` or `fast-chess` on PATH, or use `FASTCHESS=<path>`. |
| Opening book | `UHO_Lichess_4852_v1.epd` (2,632,036 positions) | `tools/UHO_Lichess_4852_v1.epd` | unzipped from https://github.com/official-stockfish/books/raw/master/UHO_Lichess_4852_v1.epd.zip. SHA-256 of the `.epd`: `7a7f6470615a69c6cf23d565417701d38732876f480af90d67b42abade35644a` |
| Stockfish (baseline only) | 19, `stockfish-windows-x86-64-universal.exe` | `tools/stockfish/` | from https://github.com/official-stockfish/Stockfish/releases/download/sf_19/stockfish-windows-x86-64-universal.zip. SHA-256 of the `.exe`: `45bc8e4969147db9c2eb533810637994619bff0eacc81ccfd9854394901bcbd0`. Its `UCI_Elo` goes from 1320 to 3190. |
| Kept builds | | `builds/kestrel-<short-hash>[.exe]` | made by `scripts/save-build.sh` |
| Match output | | `builds/matches/<new>-vs-<old>-<time>/` | `games.pgn`, `fastchess.log`, `output.txt`, `config.json` (fastchess's saved state), compliance reports |

On Windows, fastchess cannot start an engine from a relative Git Bash path, so the scripts pass absolute native paths (`cygpath -w`).

## The SPRT

```bash
SPRT=1 OLD=builds/kestrel-<old>.exe [NEW=builds/kestrel-<new>.exe] bash scripts/engine-match.sh
```

- **Builds:** `NEW` defaults to the current tree, built and kept by `scripts/save-build.sh` (a tree with uncommitted engine changes gets a `-dirty` suffix; do not test those). `OLD` is the current best build.
- **UCI check:** `fastchess --compliance` runs on both engines first; a failing build is not tested.
- **Conditions:** time control `8+0.08`, `Hash=16`, one thread each, the UHO book in random order, every opening played twice with colours swapped (`-games 2 -repeat`), concurrency = CPU threads minus one (15 on the development laptop, a Ryzen 7 5800H with 8 cores and 16 threads), `-recover` (an engine crash restarts the engine; any crash is still a bug to look at).
- **Test:** `alpha = beta = 0.05` (LLR bounds about -2.94 and +2.94), bounds in **normalized Elo** (fastchess `model=normalized`, its default, passed explicitly so the command says which scale it is).
- **Bounds:** while Kestrel is under about 2500 Elo, **gainers** (anything meant to gain strength) use `ELO0=0 ELO1=10` (the default) and **non-regression** tests (refactors, clean-ups, speed-ups, correctness fixes too rare to show Elo) use `ELO0=-10 ELO1=0`. Above about 2500: `[0, 5]` and `[-5, 0]`.
- **Cap:** `ROUNDS` (default 15,000 game pairs, so 30,000 games) is only a safety limit; the LLR normally ends the match well before.
- **Speed:** about 28 games a minute on the development laptop, so a typical SPRT of 2,000 to 6,000 games takes 1 to 3.5 hours.

**Long matches and resuming:** an SPRT can run for several hours. Start it detached (for example with `nohup ... &`) so that whatever launched it can stop without stopping the match. If a match is interrupted anyway, stop any leftover `fastchess` and engine processes and continue it with `RESUME=builds/matches/<folder> bash scripts/engine-match.sh`: fastchess reloads `config.json` with the games and statistics so far, and the report is appended to the same `output.txt`.

Rules:
- **One match at a time,** and nothing else heavy while it runs (no training or second match; short builds are acceptable).
- **Let the LLR decide.** Never stop a match because the Elo looks good or bad; cancel only for a bug (crash, illegal move, wrong build) and then start again from zero.
- **The base moves forward:** each test is against the current best build.
- **A failed idea** may get one sensible parameter variation; if that fails too, it is recorded as rejected and not merged.

### Reading the result

The final block of `output.txt`, for example from the setup check (the v2 build against itself, 60 games):

```
Results of kestrel-02e172e vs kestrel-02e172e_2 (8+0.08, 1t, 16MB, UHO_Lichess_4852_v1.epd):
Elo: -40.72 +/- 65.23, nElo: -56.06 +/- 87.91
LOS: 10.57 %, DrawRatio: 40.00 %, PairsRatio: 0.80
Games: 60, Wins: 14, Losses: 21, Draws: 25, Points: 26.5 (44.17 %)
Ptnml(0-2): [5, 5, 12, 8, 0], WL/DD Ratio: 1.00
LLR: -0.27 (-9.2%) (-2.94, 2.94) [-10.00, 0.00]
```

W/D/L are from the first engine's (the new build's) point of view. `LLR` at or above the upper bound passes the test; at or below the lower bound fails it. `Ptnml(0-2)` counts game pairs that scored 0, 0.5, 1, 1.5 and 2 points. The Elo +/- is a rough size estimate only (early stopping biases it), never the reason to keep or reject.

### In the commit

Every engine commit body ends with the SPRT line and the bench, for example:

```
SPRT 8+0.08 [0,10]: 4102 games, +11.3 +/- 6.0 Elo, LLR 2.95
Bench: 14124800
```

## Baseline rating

```bash
STOCKFISH=tools/stockfish/stockfish-windows-x86-64-universal.exe [NEW=builds/kestrel-<hash>.exe] bash scripts/baseline.sh
```

Plays a Kestrel build against Stockfish 19 limited with `UCI_LimitStrength` at `UCI_Elo` 1500, 1800 and 2100 (`LEVELS`), 400 games each (`GAMES`), same time control, hash, book and pairing as the SPRT. The scores against the three levels give a rough rating on Stockfish's `UCI_Elo` scale, recorded in [RESULTS.md](RESULTS.md). It is only rough: Stockfish calibrates `UCI_Elo` at a longer time control than 8+0.08, so the number is for tracking progress between Kestrel versions, not a rating to quote elsewhere. It is repeated at the start of v3a, the end of v3a and the end of v3b, so the README can show progress. v2 already scored 80% against the 2100 level, so the later repeats add `LEVELS="2100 2400 2700"` and play the earlier build too, so the estimate comes from matches near 50%.

## Analysis depth timing

```bash
node scripts/analysis-timing.mjs [depths] [wasm]
```

Times the Kestrel WebAssembly module (default `web/public/engine/kestrel.wasm`) in Node at each depth (default `10,11,12,13`): 284 positions from four self-play games (depth 6, from four book openings), analysed one after another with one `go depth` each, as Review does. It prints the average, median, 90th percentile and maximum per position. Kestrel's `ANALYSIS_DEPTH` (`web/src/engine/profiles.ts`) is the deepest depth whose average stays under about 400 ms. With NNUE (v3b) and `simd128`: depth 10 59 ms, 11 148 ms, 12 318 ms, 13 815 ms on average, so the depth stayed 12. With network 5 (256 hidden neurons): depth 11 284 ms, 12 755 ms, so the depth is 11. Run it with nothing else heavy running: a match in the background makes every number two to three times larger.

## Older quick check

`scripts/engine-match.sh` without `SPRT=1` keeps its original behaviour: a short match (`GAMES`, default 20, at `TC`, default `10+0.1`) of the current tree against `OLD=<build>` or a strength-limited `STOCKFISH=<path>`, with fastchess or cutechess-cli.
