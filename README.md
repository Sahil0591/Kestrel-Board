# Kestrel Board

**Kestrel Board** is a chess engine written in Rust with a self-trained NNUE evaluation, plus a browser app for playing, learning and following official games live, all running client-side, with no backend.

**Live demo:** https://kestrelboard.vercel.app

> **Status:** v3a (stronger search: about 2635 on Stockfish's `UCI_Elo` scale at 8+0.08, against v2's 2470; [results](docs/RESULTS.md)) · **In progress:** v3b (self-trained NNUE)

## Names

| Thing | Name |
|---|---|
| Project and web app | Kestrel Board |
| Repository | `Kestrel-Board` |
| Chess engine | Kestrel (Rust crate `kestrel-engine`, in `engine/`) |

## What it does

| Mode | What you get |
|---|---|
| **Play** (`#/play`) | Play Kestrel at strength 1 to 8. A live eval bar and mistake alerts show *who's winning*, never *what to play*. |
| **Review** (`#/review`) | Evaluation graph and the full game history with every move classified (mistakes and blunders flagged), who played what, and a green arrow for the engine's move wherever a different move was played (with the Engine moves switch on). With it off (the default) you practise instead: at each mistake or blunder you find the better move yourself before it's revealed. Load your last Play game or paste a PGN. |
| **Live** (`#/live`, default) | Follow official games (e.g. the World Championship) via the Lichess broadcast API, with a live eval bar, win/draw/loss chances and clocks. |

## Architecture at a glance

```mermaid
flowchart LR
    subgraph Offline["Offline: my machine"]
        DATA["Game databases<br/>GM + Lichess"] --> TRAIN["Training<br/>Python + PyTorch on CUDA"]
        TRAIN --> W["Model weights<br/>NNUE + WDL"]
    end

    subgraph Hosting["Static hosting: Vercel"]
        SITE["HTML / JS / WASM<br/>+ weights"]
    end

    subgraph Browser["Visitor's browser"]
        UI["Web app<br/>TypeScript + chessground"]
        ENG["Kestrel engine<br/>Rust → WASM, Web Worker"]
        UI <-->|UCI messages| ENG
    end

    W --> SITE
    SITE --> Browser
    LICHESS["Lichess broadcast API"] -->|live PGN stream| UI
```

Everything runs in the visitor's browser: the engine is compiled to WebAssembly, the models ship as static files, and live games are streamed directly from Lichess. Hosting is free and there are no server costs.

## Tech stack

| Part | Technology |
|---|---|
| Engine | Rust, no dependencies: bitboards with magic move generation, alpha-beta PVS search (aspiration windows; reverse futility, futility, late move and SEE pruning; history gravity; singular extensions; adaptive time management), NNUE evaluation trained on Lichess evaluations (`(768 -> 128)x2 -> 1`, incremental, SIMD; the v2 hand-crafted eval is kept for tests), UCI (native for testing, WASM for the web) |
| Training | Python, PyTorch / bullet, CUDA |
| Web app | TypeScript (strict), Vite, Vitest, chessground (`@lichess-org/chessground` 10), chessops |
| Engines in the browser | Kestrel (WASM with SIMD, about 350KB with its network) for Play and optional analysis; Stockfish 19 lite (single-threaded WASM) as the default analysis engine. Both run in Web Workers behind one UCI adapter |
| Live data | Lichess broadcast API |
| Hosting | Vercel (static) |

## Repository layout

```
engine/      Kestrel engine (crate kestrel-engine): board, movegen, search, eval, UCI
web/         TypeScript web app: board, eval bar, modes
training/    Python: NNUE export and checks, WDL model; extract/: dataset extractor; trainer/: bullet trainer (Rust)
docs/        Architecture, ML pipeline, roadmap, research notes
scripts/     check-all.sh, engine-match.sh (SPRT), baseline.sh, save-build.sh, make-dataset.sh, datagen.sh, hook setup and repo checks (em-dash, docs, hooks)
.githooks/   commit-msg and pre-commit hooks
```

## Development

Requirements: Node 22+, Rust stable (with the `wasm32-unknown-unknown` target), Python 3.11+.

```bash
bash scripts/setup-hooks.sh   # once per clone: enable the git hooks
bash scripts/check-all.sh     # every check and test suite (same as CI)
```

Run the web app locally (copies the Stockfish worker and builds Kestrel to WebAssembly into `web/public/engine/` first, so it needs Rust with the `wasm32-unknown-unknown` target):

```bash
cd web
npm ci
npm run dev       # http://localhost:5173, follows a live Lichess broadcast
npm run build     # static site in web/dist, ready for Vercel
```

Deploying: create a Vercel project with root directory `web` (keep "Include files outside the root directory" on, the build compiles `../engine`); `web/vercel.json` sets the install command (installs a minimal Rust toolchain with `web/scripts/install-rust.sh`, then `npm ci`), the build command and the output directory. No environment variables or special headers (no COOP/COEP) are needed.

Run the Kestrel engine natively (any UCI GUI can use the binary):

```bash
cd engine
cargo run --release             # UCI on stdin and stdout
cargo run --release -- bench    # deterministic node count, e.g. "Bench: 14124800"
```

Contributor and agent rules are in [AGENTS.md](AGENTS.md).

## Documentation

- [Architecture](docs/ARCHITECTURE.md): components, data flow, engine internals
- [ML pipeline](docs/ML_PIPELINE.md): datasets, NNUE, win/draw/loss model
- [Roadmap](docs/ROADMAP.md): versions, milestones, checklists
- [Design](docs/DESIGN.md): the "Magazine" UI spec, themes and colour modes
- [v3 research](docs/research/0-approach.md): decisions and sources behind the v3 plan
- [Testing](docs/TESTING.md) and [Results](docs/RESULTS.md): how engine changes are SPRT-tested, and every match result

## Credits

- Chessnut pieces by Alexis Luengas (Apache 2.0), unmodified, see `web/public/pieces/LICENSE.txt`.
- Stockfish (GPL-3.0) via the `stockfish` npm package by Nathan Rugg.
- Live games from the Lichess broadcast API.

## Licence

GPL-3.0. While the app ships Stockfish (v1-v2) the GPL applies; the project stays open source throughout.
