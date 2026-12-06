# Architecture

Kestrel Board is the web app; Kestrel is its chess engine (Rust crate `kestrel-engine`).

## 1. System overview

The project has three independent parts that only meet through files and a protocol:

- **Engine** (Rust) speaks **UCI**, so any GUI, including this app, can drive it. Stockfish and Kestrel are interchangeable behind the same adapter.
- **Web app** (TypeScript) never knows which engine it's talking to.
- **Training** (Python) runs offline and produces weight files the engine loads.

```mermaid
flowchart TB
    subgraph Web["Web app"]
        BOARD["Board UI<br/>chessground"]
        BAR["Eval bar + graph"]
        MODES["App shell + hash router<br/>Live · Play · Review"]
        ADAPTER["Engine adapter<br/>UCI over postMessage"]
        WDL["W/D/L chances<br/>v1: estimate from eval<br/>v4: WDL model in browser"]
    end

    subgraph Worker["Web Worker"]
        KESTREL["Kestrel WASM<br/>Play, optional analysis"]
        SF["Stockfish WASM<br/>default analysis"]
    end

    LICHESS["Lichess API"]
    STORE["localStorage<br/>colour mode, last game,<br/>analysis engine"]

    MODES --> BOARD
    MODES --> ADAPTER
    ADAPTER <--> KESTREL
    ADAPTER <--> SF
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
| `web/src/live/client.ts` | Lichess broadcast client: active and past rounds from one request (`listRounds`), round PGN, per-game think times (`fetchThinkTimes`), live PGN stream with an idle timeout |
| `web/src/live/stream.ts` | Splits a streamed PGN into complete games across chunk boundaries |
| `web/src/live/pgn.ts` | Parses a game PGN with chessops: moves, FEN, `[%clk]` clocks |
| `web/src/live/store.ts` | Keeps the latest state of every game in the round |
| `web/src/lib/classify.ts` | Move classes from the drop in the mover's win% (blunder, mistake, inaccuracy, good), `isFoundIt`, turning points, labels and neutral sentences |
| `web/src/lib/game.ts` | `ChessGame` on chessops: legal moves for chessground, SAN, undo, try a move at any ply, end of game (mate, stalemate, insufficient material, fifty-move rule, threefold repetition), PGN export |
| `web/src/lib/savedGame.ts` | The last finished Play game in `localStorage` (`kestrel-board:last-game`) |
| `web/src/lib/graph.ts` | Review graph geometry: ply to x, click to ply, win% to y, line path |
| `web/src/engine/adapter.ts` | Engine-agnostic UCI adapter over `postMessage`: handshake, `analyse` (`go infinite`) and `search` (`go depth / movetime / nodes`) of a FEN, stop, drop stale output, `setOption` and `newGame` queued behind a running search with an `isready` / `readyok` sync before the next `go` |
| `web/src/engine/evaluator.ts` | `PositionEvaluator`: evaluates positions one at a time at a fixed depth, each to completion, cached per FEN (score and best move, never the PV) |
| `web/src/engine/profiles.ts` | Which engine does what: `EngineKind` (`stockfish`, `kestrel`), `createEngineWorker`, `botSettings(kind, level)`, `ANALYSIS_DEPTH` (Stockfish 14, Kestrel 12), `PLAY_BOT_ENGINE` and `PLAY_EVALUATOR_ENGINE` (Kestrel), `ANALYSIS_ENGINE_DEFAULT` (Stockfish) |
| `web/src/engine/kestrel.ts`, `kestrel.worker.ts`, `kestrelHost.ts`, `kestrelUrl.ts` | Kestrel in the browser: module worker factory, the worker (queues commands until the module is loaded), the WebAssembly host (writes a UCI line into the module, reads output lines through an import, schedules search steps with `setTimeout`) and the `.wasm` URL |
| `web/src/engine/stockfish.ts` | Worker factory for Stockfish 19 lite (single-threaded WASM, served from `/engine/`) |
| `web/src/lib/settings.ts` | "Analysis engine" setting for Live and Review (`kestrel-board:analysis-engine`) and Review's Engine moves switch (`kestrel-board:review-engine-moves`) in `localStorage` |
| `web/src/app/shell.ts` | App shell: title block (navigation, kicker, H1, colour mode), footer, hash routing, shows and hides pages |
| `web/src/app/router.ts` | `#/live`, `#/play`, `#/review` routes; unknown hashes fall back to Live |
| `web/src/app/live.ts` | Live mode controller: picks round and game, wires stream, board, engine and UI; idles the engine while hidden; `setEngine` switches the analysis engine |
| `web/src/app/play.ts` | Play mode controller: bot and evaluator engines, feedback, take back, resign, end of game, saves the last game |
| `web/src/app/review.ts` | Review mode controller: loads a game (last Play game or pasted PGN), analyses it with progress and a per-engine, per-game cache, game history with every move classified (mistakes and blunders are the turning points), an Engine moves On/Off switch between analysis (best-move arrows) and practice (find a better move, the default); `setAnalysisEngine` switches engine and depth |
| `web/src/app/follow.ts` | Follows the live stream with retry and backoff (HTTP 429, dropped or idle connections); permanent 4xx errors are not retried |
| `web/src/ui/` | DOM views: title block, Live, Play and Review layouts, board (chessground, view only or movable), eval bar, evaluation graph, clocks, moves, segmented controls, promotion picker, colour mode control, theme switching |
| `web/src/styles/` | Page CSS and the Chessnut piece CSS |
| `web/scripts/copy-engine.mjs` | Copies the Stockfish worker, wasm and licence into `web/public/engine/` before dev and build |
| `web/scripts/build-kestrel.mjs` | Builds `engine/` for `wasm32-unknown-unknown` with cargo and copies `kestrel.wasm` into `web/public/engine/` before dev, test and build |
| `web/scripts/install-rust.sh` | Vercel install step: installs a minimal Rust toolchain with the wasm target when it is missing |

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
- Endpoints used: `GET /api/broadcast/top` (active rounds), `GET /api/broadcast/round/{id}.pgn` (current round PGN), `GET /api/broadcast/-/-/{id}` (round JSON, read only for each ongoing game's `thinkTime`) and `GET /api/stream/broadcast/round/{id}.pgn` (live stream, which re-sends a game's full PGN whenever it changes). A `%clk` is the time left right after a move, so on load each clock counts down from when its last move was played (now minus `thinkTime`, used only when the JSON position matches the PGN), and afterwards from the moment a new move arrives. They allow CORS and work without a token, but anonymous use is rate-limited, so the app must cope with HTTP 429 and dropped streams. Lichess sends a newline keep-alive after 60 s of silence, so a stream that receives nothing for 90 s is treated as dead and reconnected with backoff. An unknown or missing round (HTTP 4xx other than 429) is not retried: the app falls back to the first active round, else the latest past one, and says so.

## 3. Play mode (play the bot)

Play (`#/play`) runs two engine workers: the **bot** (strength limited, `Skill Level` plus a movetime from `botSettings`) and the **evaluator** (full strength, fixed depth `ANALYSIS_DEPTH`). The evaluator feeds the eval bar, the Evaluation block and the feedback; the bot only produces moves. Both are always Kestrel (`PLAY_BOT_ENGINE`, `PLAY_EVALUATOR_ENGINE` in `engine/profiles.ts`): the bot with `Skill Level` 1 to 8 and `go depth <level> movetime 1000` (level 8: `go movetime 1000`), the evaluator at depth 12.

```mermaid
sequenceDiagram
    participant U as Player
    participant A as Web app
    participant V as Evaluator (Web Worker)
    participant B as Bot (Web Worker)

    A->>V: position before / go depth 12
    V-->>A: Score before (while the player thinks)
    U->>A: Makes a move
    A-->>U: "Checking your move..."
    A->>V: position after / go depth 12
    A->>B: position after / go depth + movetime (strength)
    V-->>A: Score after
    A->>A: Win% drop from the player's point of view
    alt Drop 20 or more
        A-->>U: "Blunder" + neutral sentence
    else Drop 10 to under 20
        A-->>U: "Mistake"
    else Drop 5 to under 10
        A-->>U: "Inaccuracy"
    else Under 5
        A-->>U: "Good move"
    end
    B-->>A: bestmove
    A->>A: Wait until at least 400 ms since the bot started
    A-->>U: Bot plays its move
```

The `pv` lines the engines send are **never shown** in Play: the bot's info lines are ignored and the evaluator keeps only the score (and its best move in memory). No best move, arrows or hints reach the DOM; the contract test `web/tests/contract/training-no-hints.test.ts` checks this. Take back undoes the player's last move and the bot's reply (or cancels the bot's search). A finished game (mate, stalemate, insufficient material, fifty-move rule, threefold repetition or resignation) is saved to `localStorage` as `kestrel-board:last-game` for Review.

## 4. Post-game review

Review (`#/review`) loads the last finished Play game, or a pasted PGN, and analyses every position at the fixed depth with one evaluator, showing "Analysing 12 / 80". Results are cached per game in memory, so returning to a game is instant.

```mermaid
flowchart LR
    G["Finished game<br/>last Play game or pasted PGN"] --> AN["Analyse every position<br/>fixed depth, cached per game"]
    AN --> GR["Evaluation graph<br/>White win% per move"]
    AN --> CL["Classify moves<br/>by win% drop"]
    CL --> TP["Turning points<br/>Mistake or Blunder"]
    TP --> Q{"Player tries<br/>a better move"}
    Q -->|Within 5 win% of best| OK["Found it"]
    Q -->|Otherwise| AGAIN["Not quite, try again"]
    Q -->|Show engine move| REV["Reveal engine move"]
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
    UCI["UCI front end<br/>UciEngine + native stdin loop"] --> POS["Board<br/>bitboards + Zobrist hash"]
    UCI --> SEARCH["Searcher<br/>iterative deepening, time and skill"]
    SEARCH --> AB["Alpha-beta PVS<br/>check extension, RFP, null move, FP, LMP, SEE pruning, LMR"]
    AB --> ORD["Move ordering<br/>TT move, MVV-LVA, killers, history"]
    AB --> SEE["Static exchange evaluation"]
    ORD --> SEE
    AB --> TT[("Transposition table")]
    AB --> QS["Quiescence search"]
    AB --> GEN["Move generation"]
    AB --> EVAL["Evaluator trait<br/>told of every make and unmake"]
    QS --> EVAL
    EVAL --> NNUE["v3b: NNUE (default)<br/>lazy accumulator stack, SIMD"]
    EVAL --> HCE["v2: hand-crafted<br/>tapered material + PSTs"]
    NNUE --> NET[("Embedded network<br/>engine/nets/kestrel.nnue")]
    GEN --> POS
    SEARCH -->|info / bestmove| UCI
    BENCH["kestrel bench"] --> SEARCH
    WASM["Browser bridge<br/>session.rs + wasm.rs"] --> UCI
```

Source layout in `engine/src/`:

| Module | Diagram box | What it does |
|---|---|---|
| `uci.rs` | UCI front end | `UciEngine`: a line-oriented state machine (`handle_line` answers `uci`, `isready`, `ucinewgame`, `setoption`, `position`, `bench`, `quit`, and the non-UCI `d` (prints the FEN) and `eval` (prints `eval <cp>`, the static evaluation, used by `training/`'s checker), and returns `Control::Go` for `go`; `run_search` runs it). `run` is the native stdin loop: searches run on a scoped thread so `stop`, `isready` and `quit` are answered while searching. Options: `Hash` (1 to 256 MB, default 16), `Threads` (fixed at 1), `Skill Level` (1 to 8, default 8) |
| `board/mod.rs` | Board | `Board`: bitboards per piece type and colour, mailbox, side to move, castling, en passant, move counters, incremental Zobrist hash; make and unmake (internal undo stack), null moves, check detection, insufficient material, repetition count (looks back only `halfmove_clock` plies and never past a null move) |
| `board/types.rs`, `board/bitboard.rs`, `board/moves.rs` | Board | `Square`, `Color`, `PieceType`, `Piece`, `CastlingRights`; `Bitboard` (u64 newtype, popcount, lsb iteration); `Move` (16 bits: from, to, 4 flag bits; UCI output such as `e7e8q`, castling as `e1g1`) |
| `board/fen.rs` | Board | FEN parsing with `FenError`, FEN printing |
| `board/attacks.rs`, `board/magics.rs` | Board | Knight, king and pawn attacks as compile-time tables; bishop, rook and queen attacks via fancy magic bitboards; `between` and `line` tables. Slider tables are filled once on first use (`OnceLock`, about 1 ms) |
| `board/zobrist.rs` | Zobrist hash | Keys from a fixed-seed splitmix64 generator, computed at compile time |
| `movegen.rs` | Move generation | Stack `MoveList` (256 slots); `generate_legal` and `generate_noisy` (captures plus queen promotions) using check and pin masks |
| `perft.rs` | Move generation | `perft` (bulk counting at depth 1) and `perft_divide` |
| `search/mod.rs` | Searcher | `Searcher` (TT, killers, history, per-ply search stack, evaluator, skill level, since gravity keeps it bounded), `Limits` and time budget, `search` (a whole `go`) built on `iterate` (one iteration at a given depth, returns `None` when aborted, so a host without threads can run iterative deepening in time slices; it runs the aspiration window loop at the root, `AspirationWindow`), skill noise, mate score constants |
| `search/alphabeta.rs` | Alpha-beta | Root search inside a given window (fail-soft, stops at a fail high, stores only an exact root result in the TT) and negamax PVS with check extension, mate distance pruning, reverse futility pruning, null-move pruning, futility pruning of quiet moves, late move pruning, SEE pruning of captures and quiet moves, singular extensions (a reduced verification search with the TT move excluded, which stores nothing in the TT), late move reductions (never for killer moves), draw detection (repetition via the hash history, fifty-move rule, insufficient material), killer and history updates |
| `search/qsearch.rs` | Quiescence search | Captures and queen promotions with stand-pat, skipping captures that lose material by SEE; all evasions when in check |
| `search/ordering.rs` | Move ordering | TT move, winning and equal captures (SEE at least 0) by MVV-LVA, queen promotions, two killers per ply, quiet moves by history (always between the killers and the losing captures), losing captures (SEE below 0) by MVV-LVA, underpromotions; selection sort on demand |
| `search/see.rs` | Static exchange evaluation | `see_ge(board, move, threshold)`: whether a move wins at least `threshold` cp when both sides recapture on the target square with their least valuable attacker (swap algorithm with x-rays, early exit). Values pawn 100, knight and bishop 300, rook 500, queen 900, king 20000 |
| `search/time.rs` | Time management | `TimeManager`, shared by `search` and the browser `Session`: the hard deadline from `Limits::time_budget` and, after each completed iteration, whether another may start (best-move stability and score-drop scaling for clock-based `go`) |
| `search/tt.rs` | Transposition table | One slot per entry, depth-preferred replacement with ageing, ply-relative mate scores, size from the `Hash` option |
| `eval/mod.rs`, `eval/hce.rs` | Evaluation | `Evaluator` trait: `evaluate` (side to move's view), plus `reset` at the root and `make_move`, `unmake_move` and `make_null_move` hooks that the search calls through `Searcher::make`, `unmake`, `make_null` and `unmake_null`; `Hce`: PeSTO material and piece-square tables tapered by game phase, plus a small tempo bonus (kept for tests and comparison) |
| `eval/nnue.rs` | Evaluation | `Network`: reads a version 1 `.nnue` file (contract in `docs/ML_PIPELINE.md`), embedded with `include_bytes!` from `engine/nets/kestrel.nnue` and parsed once (`OnceLock`); `Nnue`: the default evaluator. It keeps one entry per ply with the features the move changed (at most two off and two on) and brings the accumulators up to date only when a position is evaluated, from the deepest computed entry below; a null move pushes an empty change |
| `eval/simd.rs` | Evaluation | The two inner loops with a scalar reference: the SCReLU output (`screlu_dot`, SSE2 on every x86-64, AVX2 when the CPU has it, `simd128` in WebAssembly, which `engine/.cargo/config.toml` turns on for every `wasm32-unknown-unknown` build) and the accumulator update (the compiler's vectorisation, also built for AVX2) |
| `clock.rs` | Searcher | `now_ms`: `Instant` natively, the host import `env.kestrel_now_ms` (`performance.now()`) in WASM |
| `session.rs` | Browser bridge | `Session`: UCI for hosts without threads. A `go` runs in steps (`step`), one iterative-deepening iteration per step when it fits a 30 to 240 ms slice; a cut-off iteration is retried with a longer slice, the TT keeps its work. `stop` prints `bestmove` at once |
| `wasm.rs` | Browser bridge | `wasm32` only: C ABI exports `kestrel_input_ptr`, `kestrel_input_capacity`, `kestrel_command(len)` and `kestrel_step()` over one `Session`; imports `env.kestrel_output(ptr, len)` and `env.kestrel_now_ms()`. Built as a `cdylib` without a bindings generator |
| `datagen.rs` | (training) | `kestrel datagen`: self-play games at a fixed node budget from random openings, written as NNUE training lines (`docs/ML_PIPELINE.md`, section 3) |
| `bench.rs` | kestrel bench | 12 fixed positions searched to depth 10 with cleared tables; prints `Bench: <nodes>` |

Notes:
- **Zobrist en passant convention (Polyglot style):** the en passant file is hashed only when a pawn of the side to move attacks the en passant square. The board itself keeps the en passant square after every double push, as in FEN, so `to_fen` round-trips. `from_fen` and the incremental updates in `make_move` use the same rule, and `compute_hash_from_scratch` checks it in tests.
- **Magics** were found offline by a trial-and-error search over sparse random numbers from a fixed-seed xorshift generator and are hard-coded in `board/magics.rs`. Regenerate them with `cargo test --release --lib print_magics -- --ignored --nocapture`. Building the tables asserts that every magic maps each occupancy to the right attack set.
- **Legality:** king moves are tested with the king removed from the occupancy; in double check only the king moves; otherwise moves are masked by the check mask (capture or block) and pinned pieces by the line through their king. En passant is verified by recomputing attacks on the king after both pawns move (covers the horizontal pin case).

Move generation is verified with **perft** against published node counts (`engine/tests/contract/perft.rs`) before anything else is built on top of it. Deeper counts, including start position depth 6, run with `cargo test --release -- --ignored` (start position perft(6) takes about 0.5 s, roughly 240 Mnps, on the development machine).

### Search details

- **Mate scores:** `MATE - plies`, stored in the TT relative to the node. UCI prints `score mate N` in moves (negative when the side to move gets mated); a position without legal moves answers `bestmove (none)` after an `info depth 0 score mate 0` (checkmate) or `score cp 0` (stalemate) line.
- **Time:** `TimeManager` (`search/time.rs`) is used by both `search` and the browser `Session`, so both stop at the same points. `movetime` is a hard limit and new iterations start until it is reached; `go depth`, `go nodes` and `go infinite` have no time limit. With `wtime/btime` the base target is `time / 30 + inc / 2` (or `/ movestogo`, at most 30) and the hard limit a third of the clock (never closer than 50 ms to zero), the abort deadline of every iteration. After each completed iteration the target is scaled by best-move stability, the number of consecutive completed iterations with the same best move (0: x1.4, 1: x1.2, 2: x1.0, 3: x0.9, 4 or more: x0.8), and by x1.2 when the score fell by 30 cp or more since the previous iteration, then clamped to the hard limit; no new iteration starts once the scaled target is gone (`NEXT_ITER_FRACTION` 1.0; stopping at half of it lost to the plain soft budget). A depth the browser retries after a slice cut-off is not a new iteration for the stability count. The clock and the stop flag are checked every 2048 nodes. `go infinite` (or `go` without limits) prints `bestmove` only after `stop`.
- **Iterative deepening:** each iteration searches the previous iteration's best move first at the root, whatever the TT slot holds. When an iteration is aborted (time, `stop`, node limit), the last completed iteration is played, unless the aborted one already proved another root move better than that move (fail-high and a completed full-window re-search); then that move is played with the last completed depth and score. `search` and the browser `Session` share this rule (`choose_after_abort`).
- **Aspiration windows:** from depth 4 on, `iterate` searches the root with the window `previous score +- 25` cp instead of `(-INF, INF)`. On a fail low only alpha moves (to `score - delta`), on a fail high only beta (to `score + delta`), then `delta` doubles (25, 50, 100, 200, 400); once it would exceed 500, or when the failing score is a mate score, the re-search uses the full window. The previous score is forgotten at the start of each `go`, a mate score or skill noise (levels 1 to 4) keeps the full window, and a completed iteration's score is always exact (inside its last window). A re-search after a fail high searches the failing move first; the first root move of the first attempt and any move proven better than it stay valid across the re-searches, so an abort during a re-search falls back as below. The browser `Session` gets the same loop through `iterate`.
- **Search stack:** `Searcher.stack` holds one `Frame` per ply on the heap (`MAX_PLY + 4` entries, kept out of the recursion's stack frames for the 1 MB wasm32 stack). `negamax` writes its ply's entry on entry, before any child is searched, so an entry read further up the path never comes from another branch; the root writes an empty entry. A frame holds the node's static eval (computed once per node, none in check, and reused by null move). It also holds the move excluded at that ply while a singular extension verification search runs (none otherwise): the verification search is a second `negamax` call at the same ply and keeps the field when it writes the frame. A node is **improving** when its static eval is higher than the one two plies up (the same side's previous node), or four plies up when the node two plies up was in check; with nothing to compare, it is not.
- **Reverse futility pruning:** at a non-PV node, not in check, with depth at most 6 and neither beta nor the static eval a mate score, the node returns its static eval at once when `static eval - 80 x (depth - improving)` cp is still at or above beta (nothing is stored in the TT). It runs before null move, which covers the deeper nodes.
- **Futility pruning:** at a non-PV node, not in check, with depth at most 5 and neither alpha, beta nor the static eval a mate score, a quiet move (no capture, no promotion) that does not give check is skipped when `static eval + 90 + 90 x (depth + improving)` cp is at or below alpha. The first move of a node is never skipped, so every node searches at least one move. A skipped move gets no history penalty, and the node's fail-soft score is raised to at most that futility value (still at or below alpha), so a fail-low result stays an upper bound for the skipped moves.
- **Late move pruning:** at a non-PV node, not in check, with depth at most 6 and neither alpha nor beta a mate score, once `4 + depth^2` quiet moves (half of that, rounded down, when not improving) have been searched, the remaining quiet moves are skipped. The count is of quiet moves actually searched (not the move index; moves skipped by futility pruning do not count). Captures, promotions, moves that give check, killers and the TT move are always searched; the move picker hands out winning captures and queen promotions before the quiets and losing captures after them, so the loop simply passes over the prunable quiets. A skipped move gets no history penalty and never becomes the best move, and the node's fail-soft score is raised to alpha, so a fail-low result stays an upper bound for the skipped moves.
- **History gravity:** `history[side][from][to]` scores quiet moves. On a quiet beta cutoff at depth `d` the cutoff move gets `bonus = min(150 x d, 1500)` and every quiet move searched before it in that node gets `-bonus`, each applied as `h += bonus - h x |bonus| / 16384` (in 64-bit integers). A bonus on a high entry adds little and on a low entry a lot, so every entry stays within `[-16384, 16384]` without halving or ageing; the table is kept across searches and cleared only by `ucinewgame`. That range lies below the killers and above the losing captures in move ordering.
- **Singular extensions:** at a node other than the root, with depth at least 8, a ply below twice the root depth, and a legal TT move whose entry is a lower bound or exact, was searched at least `depth - 3` deep and is not a mate score, the node first runs a verification search: the same node at depth `(depth - 1) / 2` with the null window `(s_beta - 1, s_beta)`, `s_beta = TT score - 2 x depth` cp, and the TT move excluded. If it fails low (every other move stays below `s_beta`), the TT move is singular and is searched one ply deeper (an extension of exactly one ply; no double or negative extensions and no multi-cut yet). The verification search skips the excluded move, does not add the check extension again, ignores the TT entry (no cutoff, no TT move), skips reverse futility pruning, null move and a nested singular test, and stores nothing in the TT, so the node's real entry is never overwritten by a bound that ignores its best move; futility, late move and SEE pruning stay on, since a skipped move only raises the result to at most `s_beta - 1`.
- **Static exchange evaluation (SEE):** `see_ge` plays out the exchange on the target square with the least valuable attacker each time, recomputing the attackers with the capturer removed from the occupancy so sliders behind it (x-rays) join in; either side may stop when going on would lose, and a king may only capture onto a square the opponent no longer attacks. It ignores pins and checks. En passant removes the captured pawn from beside the target square; a promotion counts the new piece minus the pawn for the first move only (a later pawn recapture on the last rank counts as a pawn); castling is worth 0; a quiet move is worth minus what the opponent wins by taking the moved piece. Uses: **ordering** puts captures with SEE at least 0 above the killers (MVV-LVA among them) and captures with SEE below 0 after every quiet move, above underpromotions (capture-promotions always count as winning); **quiescence** skips captures with SEE below 0 when not in check; **SEE pruning** in the main search, at a non-PV node, not in check, with depth at most 6 and neither alpha nor beta a mate score, skips a move after the first one when it is a capture with SEE below `-90 x depth` cp or a quiet move with SEE below `-20 x depth^2` cp. Promotions, killers, the TT move and moves that give check are never skipped. Bookkeeping as for late move pruning: no history penalty, never the best move, and the fail-soft score is raised to alpha.
- **Skill Level** `n`: levels 1 to 7 cap the depth at `n` (level 8 is full strength within the given limits). At levels 1 to 4 every root move is searched with a full window and gets a deterministic offset of up to `(5 - n) x 40` cp, seeded from the position hash, the level and the move (splitmix64); the best noisy score is played and its real score reported. Mate scores get no noise.
- **Bench:** `kestrel bench [depth]` (or the UCI command `bench`) is deterministic; every engine commit carries its node count as `Bench: <number>`.
- **Strength check:** `scripts/engine-match.sh` plays a short match with fastchess or cutechess-cli against a previous build (`OLD=...`) or a strength-limited Stockfish (`STOCKFISH=...`). It is optional and not run in CI.
