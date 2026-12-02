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
    section v3
    Dataset pipeline           :v3a, after v2c, 1w
    NNUE training + inference  :v3b, after v3a, 4w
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

- [ ] Dataset pipeline (extract, filter, label)
- [ ] Train first network on CUDA
- [ ] Quantise + export weights
- [ ] Incremental accumulator in the engine, SIMD
- [ ] Baseline match of v2 in fastchess or Cute Chess with `scripts/engine-match.sh` (needs a match runner installed)
- [ ] SPRT test vs v2, record Elo gain
- [ ] First self-play retraining round

## v4: WDL predictor

- [ ] Dataset of positions with clocks, ratings and results
- [ ] Train and calibrate the model
- [ ] Run in the browser, show win/draw/loss in live mode
- [ ] Compare accuracy with the plain eval curve

## Polish

- [ ] README write-up: decisions and trade-offs
- [ ] Graphs: Elo per version, training curves, calibration
- [ ] Demo GIF of a live game
