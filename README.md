# Kestrel Board

**Kestrel Board** is a chess engine written in Rust with a self-trained NNUE evaluation, plus a browser app for playing, learning and following official games live, all running client-side, with no backend.

> **Status:** v1 in progress (tooling and CI in place) · **Current milestone:** v1 (live mode on Stockfish)

## Names

| Thing | Name |
|---|---|
| Project and web app | Kestrel Board |
| Repository | `Kestrel-Board` |
| Chess engine | Kestrel (Rust crate `kestrel-engine`, in `engine/`) |

## What it does

| Mode | What you get |
|---|---|
| **Training** | Play the bot at an adjustable strength. A live eval bar and mistake alerts show *who's winning*, never *what to play*. |
| **Post-game review** | Evaluation graph of the whole game, turning points flagged. You find the better move yourself before it's revealed. |
| **Live** | Follow official games (e.g. the World Championship) via the Lichess broadcast API, with a live eval bar, win/draw/loss chances and clocks. |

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
| Engine | Rust (native for testing, WASM for the web) |
| Training | Python, PyTorch / bullet, CUDA |
| Web app | TypeScript, Vite, chessground |
| Live data | Lichess broadcast API |
| Hosting | Vercel (static) |

## Repository layout

```
engine/      Kestrel engine (crate kestrel-engine): board, movegen, search, eval, UCI
web/         TypeScript web app: board, eval bar, modes
training/    Python: data pipeline, NNUE training, WDL model
docs/        Architecture, ML pipeline, roadmap
scripts/     check-all.sh, hook setup and repo checks (em-dash, docs, hooks)
.githooks/   commit-msg and pre-commit hooks
```

## Development

Requirements: Node 22+, Rust stable (with the `wasm32-unknown-unknown` target), Python 3.11+.

```bash
bash scripts/setup-hooks.sh   # once per clone: enable the git hooks
bash scripts/check-all.sh     # every check and test suite (same as CI)
```

Contributor and agent rules are in [AGENTS.md](AGENTS.md).

## Documentation

- [Architecture](docs/ARCHITECTURE.md): components, data flow, engine internals
- [ML pipeline](docs/ML_PIPELINE.md): datasets, NNUE, win/draw/loss model
- [Roadmap](docs/ROADMAP.md): versions, milestones, checklists

## Licence

GPL-3.0. While the app ships Stockfish (v1-v2) the GPL applies; the project stays open source throughout.
