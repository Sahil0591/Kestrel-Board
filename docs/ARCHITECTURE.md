# Architecture

Kestrel Board is the web app; Kestrel is its chess engine (Rust crate `kestrel-engine`).

## 1. System overview

The project has three independent parts that only meet through files and a protocol:

- **Engine** (Rust) speaks **UCI**, so any GUI, including this app, can drive it. Stockfish and my engine are interchangeable.
- **Web app** (TypeScript) never knows which engine it's talking to.
- **Training** (Python) runs offline and produces weight files the engine loads.

```mermaid
flowchart TB
    subgraph Web["Web app"]
        BOARD["Board UI<br/>chessground"]
        BAR["Eval bar + graph"]
        MODES["Mode controller<br/>v1: Live · v2: Training, Review"]
        ADAPTER["Engine adapter<br/>UCI over postMessage"]
        WDL["W/D/L chances<br/>v1: estimate from eval<br/>v4: WDL model in browser"]
    end

    subgraph Worker["Web Worker"]
        ENGINE["Engine WASM<br/>Stockfish → Kestrel"]
    end

    LICHESS["Lichess API"]
    STORE["localStorage<br/>v1: colour mode<br/>v2: saved games"]

    MODES --> BOARD
    MODES --> ADAPTER
    ADAPTER <--> ENGINE
    ADAPTER --> BAR
    ADAPTER --> WDL
    WDL --> BAR
    LICHESS --> MODES
    MODES <--> STORE
```

The engine runs inside a **Web Worker** so long searches never freeze the page.

### Web app code map

| Path | What it does |
|---|---|
| `web/src/types.ts` | Shared types: engine scores, UCI messages, evaluations, themes, broadcast games and clocks |
| `web/src/lib/eval.ts` | Win% curve, flip to White's point of view, score formatting, W/D/L estimate from the eval |
| `web/src/lib/uci.ts` | Parses engine output lines (`info`, `bestmove`, ...) and builds UCI commands |
| `web/src/lib/theme.ts` | Theme palette, colour modes, verdict text, anti-flicker theme stabiliser |
| `web/src/live/client.ts` | Lichess broadcast client: active and past rounds from one request (`listRounds`), round PGN, live PGN stream with an idle timeout |
| `web/src/live/stream.ts` | Splits a streamed PGN into complete games across chunk boundaries |
| `web/src/live/pgn.ts` | Parses a game PGN with chessops: moves, FEN, `[%clk]` clocks |
| `web/src/live/store.ts` | Keeps the latest state of every game in the round |
| `web/src/engine/adapter.ts` | Engine-agnostic UCI adapter over `postMessage`: handshake, analyse a FEN, stop, drop stale output |
| `web/src/engine/stockfish.ts` | Worker factory for Stockfish 19 lite (single-threaded WASM, served from `/engine/`) |
| `web/src/app/live.ts` | Live mode controller: picks round and game, wires stream, board, engine and UI |
| `web/src/app/follow.ts` | Follows the live stream with retry and backoff (HTTP 429, dropped or idle connections); permanent 4xx errors are not retried |
| `web/src/ui/` | DOM views: page layout, board (chessground), eval bar, clocks, moves, colour mode control, theme switching |
| `web/src/styles/` | Page CSS and the Chessnut piece CSS |
| `web/scripts/copy-engine.mjs` | Copies the Stockfish worker, wasm and licence into `web/public/engine/` before dev and build |

The UI design (layout, colours, themes, fonts, pieces) is specified in [DESIGN.md](DESIGN.md).

## 2. Live mode

```mermaid
sequenceDiagram
    participant L as Lichess broadcast API
    participant A as Web app
    participant E as Engine (Web Worker)
    participant P as W/D/L estimate (v4: WDL model)

    A->>L: Open PGN stream for the round
    loop Every move played on the board
        L-->>A: New move + clocks
        A->>A: Update board
        A->>E: stop
        A->>E: position fen ... / go infinite
        loop As search deepens
            E-->>A: info depth N score cp X
            A->>P: eval (v4 adds clocks, ratings, material)
            P-->>A: Win / draw / loss %
            A->>A: Update eval bar, score, verdict, theme
        end
    end
```

Notes:
- The stream is only as live as the official feed; some events delay moves on purpose.
- Engine scores are from the side to move's view: flip the sign when Black is to move.
- Endpoints used: `GET /api/broadcast/top` (active rounds), `GET /api/broadcast/round/{id}.pgn` (current round PGN) and `GET /api/stream/broadcast/round/{id}.pgn` (live stream, which re-sends a game's full PGN whenever it changes). They allow CORS and work without a token, but anonymous use is rate-limited, so the app must cope with HTTP 429 and dropped streams. Lichess sends a newline keep-alive after 60 s of silence, so a stream that receives nothing for 90 s is treated as dead and reconnected with backoff. An unknown or missing round (HTTP 4xx other than 429) is not retried: the app falls back to the first active round, else the latest past one, and says so.

## 3. Training mode (play the bot)

```mermaid
sequenceDiagram
    participant U as Player
    participant A as Web app
    participant E as Engine

    U->>A: Makes a move
    A->>E: Evaluate position before and after
    E-->>A: Scores
    A->>A: Compute win% drop
    alt Drop over 20%
        A-->>U: "Blunder": no best move shown
    else Drop over 10%
        A-->>U: "Mistake"
    else
        A-->>U: Eval bar updates only
    end
    A->>E: go depth N (strength setting)
    E-->>A: bestmove
    A-->>U: Bot plays its move
```

The `pv` line the engine sends is **never shown** in training mode, only the score.

## 4. Post-game review

```mermaid
flowchart LR
    G["Finished game"] --> AN["Analyse every position<br/>fixed depth"]
    AN --> GR["Evaluation graph"]
    AN --> CL["Classify moves<br/>by win% drop"]
    CL --> TP["Flag turning points"]
    TP --> Q{"Player tries<br/>a better move"}
    Q -->|Found it| OK["Confirm + explain"]
    Q -->|Gives up| REV["Reveal engine move"]
```

## 5. Eval bar

Centipawns are mapped to a win percentage so the bar moves smoothly (same curve Lichess uses):

```
win% = 50 + 50 × (2 / (1 + e^(−0.00368208 × cp)) − 1)
```

A forced mate fills the bar completely. In v1 the result prediction is an estimate derived from the same curve (`estimateWdl` in `web/src/lib/eval.ts`). In v4 the bar can switch to the WDL predictor's output, which accounts for clocks and ratings.

## 6. Engine internals

```mermaid
flowchart TB
    UCI["UCI loop<br/>reads commands"] --> POS["Board<br/>bitboards + Zobrist hash"]
    UCI --> SEARCH["Search<br/>iterative deepening"]
    SEARCH --> AB["Alpha-beta<br/>+ null move, LMR"]
    AB --> ORD["Move ordering<br/>TT move, captures, killers"]
    AB --> TT[("Transposition table")]
    AB --> QS["Quiescence search"]
    AB --> GEN["Move generation"]
    QS --> EVAL["Evaluation"]
    EVAL --> HCE["v2: hand-crafted<br/>material + PSTs"]
    EVAL --> NNUE["v3: NNUE<br/>incremental accumulator"]
    GEN --> POS
    SEARCH -->|info / bestmove| UCI
```

Source layout in `engine/src/` (placeholders until v2, each documented with the version that fills it in):

| Module | Diagram box |
|---|---|
| `uci.rs` | UCI loop (answers `uci`, `isready`, `quit` today) |
| `board/mod.rs`, `board/zobrist.rs` | Board, bitboards + Zobrist hash |
| `movegen.rs` | Move generation |
| `search/mod.rs`, `search/alphabeta.rs`, `search/ordering.rs`, `search/tt.rs`, `search/qsearch.rs` | Search, alpha-beta, move ordering, transposition table, quiescence |
| `eval/mod.rs`, `eval/hce.rs`, `eval/nnue.rs` | Evaluation, hand-crafted (v2), NNUE (v3) |

Move generation is verified with **perft** against published node counts before anything else is built on top of it.
