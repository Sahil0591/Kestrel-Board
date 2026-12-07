# Roadmap

Every version is a finished, deployable project on its own. Don't start the next one until the current one is live.

```mermaid
flowchart LR
    V1["v1<br/>Live mode<br/>on Stockfish"] --> V2["v2<br/>Kestrel engine<br/>+ training & review"]
    V2 --> V3["v3<br/>Self-trained NNUE"]
    V3 --> V4["v4<br/>WDL predictor"]
    V4 -.-> V5["Optional<br/>Leela-style engine"]
```

## Rough timeline

Estimates only, adjust as I go.

```mermaid
gantt
    title Rough plan
    dateFormat YYYY-MM-DD
    axisFormat %b
    section v1
    Web app + live mode        :done, v1, 2026-11-30, 2d
    Deploy to Vercel           :done, v1d, after v1, 1d
    section v2
    Board + movegen + perft    :done, v2a, after v1d, 1d
    Search + hand eval + UCI   :done, v2b, after v2a, 1d
    WASM + play & review       :done, v2c, after v2b, 1d
    section v3a
    SPRT workflow + baseline   :done, v3t, after v2c, 3d
    Search review + upgrades   :done, v3s, after v3t, 2w
    section v3b
    Dataset pipeline           :v3d, after v3s, 1w
    NNUE training + inference  :v3n, after v3d, 4w
    section v4
    WDL predictor              :v4, after v3b, 3w
    section Polish
    Write-up + graphs          :p, after v4, 1w
```

## v1: Live mode on Stockfish

- [x] Vite + TypeScript project, chessground board
- [x] Stockfish WASM in a Web Worker, UCI adapter
- [x] Eval bar with win% curve, sign flip for Black
- [x] Lichess broadcast stream → board updates
- [x] Clocks display
- [x] Handle Lichess rate limits and dropped streams (retry with backoff)
- [x] Magazine design: light, dark and winning colour modes
- [x] Deploy to Vercel, link in README

## v2: Kestrel engine, training mode and review

- [x] Board representation (bitboards) + Zobrist hashing
- [x] Legal move generation, passing perft suites
- [x] Alpha-beta, iterative deepening, quiescence
- [x] Move ordering + transposition table
- [x] Hand-crafted eval (material + piece-square tables)
- [x] UCI protocol, contract tested over the real binary; skill levels 1 to 8; `kestrel bench`
- [x] Compile to WASM, swap out Stockfish (Play runs on Kestrel; Live and Review can switch between Stockfish and Kestrel)
- [x] Play mode (training): adjustable strength, mistake alerts, no best moves
- [x] Post-game review: eval graph, turning points, reveal on request
- [x] Review: best-move arrows on every move (hidden while finding a better move), with an Engine moves On/Off switch (Off, the default, is practice: find a better move without arrows)
- [x] Review: full game history with every move classified, and who played each move
- [x] Board coordinates (files below, ranks on the right)

## v3: Self-trained NNUE

Goal: make Kestrel much stronger in two steps, a stronger search first (**v3a**, branch `v3-search`) and then a trained NNUE evaluation in place of the hand-crafted one (**v3b**, branch `v3-nnue`), each its own pull request. The decisions behind the plan, with sources, are in [docs/research/0-approach.md](research/0-approach.md); notes for each reading plan step go next to it in `docs/research/`. Stockfish has no single paper to replicate: it is built from published techniques and tested change by change. So the plan is to read the source of each idea, build it in Kestrel ourselves, and keep it only when a match proves it gains Elo.

### Reading plan

Read each step before building it. Stockfish (GPLv3, like Kestrel) is a reference for checking our understanding, not code to copy: every idea is re-implemented here from the papers and the wiki.

1. **Testing first.** Chess Programming Wiki (https://www.chessprogramming.org): "Match Statistics" and "Sequential Probability Ratio Test". Build: an SPRT workflow around `scripts/engine-match.sh`, so every later change is measured.
2. **Search foundations, to check what Kestrel already has.** Knuth and Moore (1975), "An Analysis of Alpha-Beta Pruning"; Reinefeld (1983) on NegaScout / principal variation search; Zobrist (1970) on hashing; Donninger (1993), "Null Move and Deep Search". Build: nothing new; review `engine/src/search/` against them and fix what differs.
3. **Search upgrades Kestrel is missing.** Wiki pages "Aspiration Windows", "Static Exchange Evaluation", "Futility Pruning" and "Reverse Futility Pruning", "Late Move Pruning", "History Heuristic" (gravity, capture and continuation history), "Time Management", "Singular Extensions"; Heinz (1998), "Extended Futility Pruning". Build: one technique at a time, in the order of the tasks below, each SPRT-tested against the current best build, Elo recorded in the commit body.
4. **NNUE.** Yu Nasu (2018), "Efficiently Updatable Neural-Network-based Evaluation Functions for Computer Shogi" (the original NNUE paper), then the Stockfish trainer's documentation (https://github.com/official-stockfish/nnue-pytorch, `docs/nnue.md`): network layout, the incremental accumulator, quantisation, training data. Build: the tasks below, from the dataset to the SPRT test.
5. **Speed in the browser.** WebAssembly SIMD (`simd128`) for the NNUE inner loops; Wiki "Lazy SMP" for threads, which in the browser needs `SharedArrayBuffer` and COOP/COEP headers on Vercel. Build: SIMD with the accumulator; threads only if the headers do not break the Lichess and engine loading.
6. **Later, for the optional v5.** Silver et al. (2017/2018), AlphaZero.

### Tasks: v3a, stronger search

- [x] Approach and sources ([docs/research/0-approach.md](research/0-approach.md))
- [x] SPRT mode in `scripts/engine-match.sh` (fastchess, 8+0.08, UHO book), `docs/TESTING.md` and `docs/RESULTS.md`
- [x] Baseline match of v2 against Stockfish at a few `UCI_Elo` settings, to estimate Kestrel's rating (about 2340, `docs/RESULTS.md`)
- [x] Search review against the foundations (reading plan step 2), real bugs fixed and SPRT-tested (fixes 1 to 3 kept; 4 and 5 rejected, `docs/RESULTS.md`)
- [x] Search upgrades, one at a time, each kept only if its SPRT passes: aspiration windows, reverse futility pruning, futility pruning, late move pruning, static exchange evaluation, history gravity, capture history, continuation history, time management, singular extensions (all kept except capture and continuation history, rejected; time management kept as its variation, `docs/RESULTS.md`)
- [x] Raise Kestrel's `ANALYSIS_DEPTH` in Review as far as about 400 ms per position allows (10 to 12: about 220 to 240 ms per position on average in WebAssembly, against 450 to 460 ms at depth 13, `scripts/analysis-timing.mjs`; Play's evaluator uses the same depth)
- [x] Baseline match repeated at the end of v3a (v2 and v3a at `UCI_Elo` 2100, 2400 and 2700: v3a scores 67 to 108 Elo more at each level, about 2635 against v2's 2470, `docs/RESULTS.md`)

### Tasks: v3b, self-trained NNUE

- [x] Reading notes for steps 4 and 5 ([docs/research/4-nnue.md](research/4-nnue.md), [docs/research/5-browser-speed.md](research/5-browser-speed.md)); the network contract (features, quantisation, `.nnue` format) in `docs/ML_PIPELINE.md`
- [x] Dataset pipeline (extract, filter, label) from the Lichess evaluation database (`scripts/make-dataset.sh`, `training/extract`: 253 million training positions)
- [x] Train first network on CUDA with bullet (`training/trainer`, 40 superbatches in 7 minutes on the RTX 3050)
- [x] Quantise + export weights, with a PyTorch checker (`kestrel_training.nnue`, `kestrel_training.check_nnue`)
- [ ] Incremental accumulator in the engine, SIMD (AVX2, NEON, WebAssembly `simd128`): done except NEON (scalar on ARM for now)
- [x] SPRT test vs the best v3a build, record Elo gain (network 1: passed `[0, 5]` in 336 games, about +345 Elo, `docs/RESULTS.md`)
- [x] Self-play data generation (`kestrel datagen`) and self-play retraining: three rounds, 137.6 million positions; network 8, trained on them alone, is the best network (`docs/RESULTS.md`)
- [x] NNUE Kestrel in the browser (`kestrel.wasm` built with `simd128`, about 350 KB with its network; `ANALYSIS_DEPTH` stayed 12: 318 ms per position on average, against 815 ms at depth 13 and 553 ms at depth 12 without SIMD; with network 5's 256 hidden neurons, about 545 KB, it drops to 11: 284 ms, against 755 ms at depth 12)
- [ ] Network upgrades: king buckets (network 6 failed, its variation still to play), wider hidden layer (done: network 5, 256 hidden; output buckets rejected for now, one retry still to play, `docs/RESULTS.md`)
- [ ] Baseline match repeated at the end of v3b

## v4: WDL predictor

- [ ] Dataset of positions with clocks, ratings and results
- [ ] Train and calibrate the model
- [ ] Run in the browser, show win/draw/loss in live mode
- [ ] Compare accuracy with the plain eval curve

## Polish

- [ ] README write-up: decisions and trade-offs
- [ ] Graphs: Elo per version, training curves, calibration
- [ ] Demo GIF of a live game
