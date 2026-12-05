# v3 step 3: search upgrades

Reading plan step 3 of the v3 roadmap: the ten search upgrades from `docs/research/0-approach.md` (section 2), in that order. For each one: the idea in our own words, where it goes in Kestrel, a first set of parameters to start the SPRT from, tests and risks. Nothing in the code is changed by this step.

Line numbers refer to branch `v3-search` at commit `02e172e`, the same as `docs/research/2-search-review.md`. Two fixes from that review are being made in parallel and are assumed below: the TT move is no longer overwritten at fail-low nodes, and killer moves are no longer reduced by LMR. Their exact lines will move; the function names stay.

Every parameter here is a **starting point** taken from the typical ranges the sources describe, not a tuned constant from any engine. Kestrel's own values come from its own SPRT matches (`docs/TESTING.md`), and each upgrade is one SPRT against the current best build.

## What was read

| Source | Read | Notes |
|---|---|---|
| Wiki: Aspiration Windows | yes | |
| Wiki: Reverse Futility Pruning | yes | |
| Wiki: Futility Pruning (with the Extended Futility Pruning and Move Count Based Pruning sections) | yes | |
| Wiki: Late Move Pruning | **no** | The page returned 404. Late move pruning is covered from the "Move Count Based Pruning" section of the Futility Pruning page and from sf_wisdom. |
| Wiki: Static Exchange Evaluation, SEE - The Swap Algorithm | yes | |
| Wiki: History Heuristic | yes | Covers gravity, malus, capture history and continuation history briefly. |
| Wiki: Capture History, Counter Move History | **no** | Both URLs returned 404; the History Heuristic and Countermove Heuristic pages were used instead. |
| Wiki: Countermove Heuristic | yes | |
| Wiki: Time Management | yes | |
| Wiki: Singular Extensions | yes | |
| Heinz (1998), "Extended Futility Pruning", ICCA Journal 21(2) | partly | Read through the wiki page and the author's own HTML version of the article on his DarkThought pages (people.csail.mit.edu/heinz/dt/, contents page `node18.html` and the sections `node24.html`, `node27.html`, `node31.html`). The PostScript copy linked there was not downloaded. |
| kevlu8, "The gruelling road to 2800 Elo" (Lichess blog) | **no** | The page returned HTTP 403 to the fetcher (Lichess blocks bots). The reported gains below come from `0-approach.md`, which was written from that blog earlier. |
| rentry.co/sf_wisdom | yes | Collected notes on how Stockfish's search techniques interact. Used for interactions and ideas only; none of its Stockfish formulas or constants are used here. |

## Kestrel today, as far as these upgrades care

- `Searcher` (`engine/src/search/mod.rs:190-206`) holds the TT, `killers: Vec<[Move; 2]>`, `history: [[[i32; 64]; 64]; 2]` (32 KB, stored inline in the struct), the evaluator and per-iteration state. There is no per-ply search stack apart from `pv_table` and `pv_len`.
- `search_root` (`engine/src/search/alphabeta.rs:20-92`) always uses the window `(-INF, INF)` (`:42-43`) and stores an `Exact` root entry after a finished iteration (`:87-90`).
- `negamax` (`alphabeta.rs:110-269`): draws, mate distance pruning, check extension at node entry (`:136-139`), quiescence at `depth <= 0`, TT probe and cutoff at non-PV nodes (`:149-164`), null move with `eval >= beta` (`:166-182`; the static eval is only computed there, `:170`), legal move generation (`:184-188`), ordering (`:190-193`), the move loop with PVS and a two-step LMR (`:200-258`), TT store (`:260-267`), `reward_quiet` (`:273-292`). `gives_check` is only known after `make_move` (`:203-204`).
- `qsearch` (`engine/src/search/qsearch.rs:14-75`): stand pat (`:45-50`), every capture and queen promotion in MVV-LVA order (`:51-54`), no SEE.
- Ordering (`engine/src/search/ordering.rs:19-53`): TT move, captures by MVV-LVA (`:37-45`), quiet queen promotions, killer 1, killer 2, history (`:56`).
- Driver: `Searcher::search` (`mod.rs:334-399`) and `Searcher::iterate` (`mod.rs:300-329`); the browser `Session::step` (`engine/src/session.rs:133-185`) calls `iterate` itself in time slices and repeats a depth from scratch when a slice cuts it off (`:166-172`).
- Time: `Limits::time_budget` (`mod.rs:69-92`), soft `time / min(movestogo, 30) + inc / 2`, hard about a third of the clock. No new iteration starts after the soft limit (`mod.rs:380-382`, `session.rs:164`).
- Scores: `MATE = 32000`, `MATE_BOUND = MATE - 128` (`mod.rs:24-30`). The evaluation (`engine/src/eval/hce.rs:207-217`, `fn evaluate(&self, board: &Board) -> i32`) is PeSTO material and piece-square tables plus a 10 cp tempo, side to move's view, and never comes near the mate range. A pawn is worth 82 (middlegame) to 94 (endgame) in this scale (`hce.rs:13-15`).
- Stack: one `negamax` frame is about 2 KB (a 256-move list, 256 ordering scores, 64 tried quiets). Native search runs on a 2 MB thread, wasm32 has 1 MB. Anything large must live in `Searcher` on the heap, never in a frame.

## Shared groundwork: a per-ply search stack

Upgrades 2, 3, 4, 8 and 10 all need to know something about earlier plies (the static eval two plies up, the move played one and two plies up, an excluded move). Build this once, before upgrade 2, as a non-functional refactor:

```
struct Frame {
    static_eval: i32,     // NO_EVAL when in check or not computed
    moved: u16,           // (coloured piece index 0..11) * 64 + to square; NONE for a null move or the root
    excluded: Move,       // singular extension, Move::NULL otherwise
}
Searcher.stack: Vec<Frame>   // MAX_PLY + 4 entries on the heap; index ply + 2 so ply - 2 is always valid
```

`negamax` writes `stack[ply].static_eval` after the TT probe, and `stack[ply].moved` before each recursive call (the null move writes `NONE`). The `improving` flag is then:

```
improving = !in_check
            && stack[ply - 2].static_eval != NO_EVAL
            && static_eval > stack[ply - 2].static_eval
```

(If the node two plies up was in check, a fallback is to look four plies up, or simply call it not improving.) The static eval is computed once per node when not in check and reused by null move (`alphabeta.rs:170` calls `evaluate` today).

Test: a non-regression SPRT `[-10, 0]` and an unchanged `Bench:` number (behaviour must not change).

## 1. Aspiration windows

**The idea.** Iterative deepening gives a good guess of the next score: the score of the last iteration. Search the root with a narrow window around that guess instead of `(-INF, INF)`. Narrow windows cut more, so a successful iteration is cheaper. If the true score lies outside, the root search fails low or high and must be repeated with a wider window. The wiki's advice is to widen only the side that failed and keep the other bound, because a full search is unstable and widening both can make the re-search fail on the other side.

```
if depth >= ASP_MIN_DEPTH and |prev_score| < MATE_BOUND:
    delta = ASP_DELTA
    alpha = prev_score - delta; beta = prev_score + delta
else:
    alpha = -INF; beta = INF
loop:
    score = search_root(depth, alpha, beta)
    if aborted: return
    if score <= alpha:   alpha = max(score - delta, -INF)     # fail low: lower alpha only
    elif score >= beta:  beta  = min(score + delta, INF)      # fail high: raise beta only
    else: break                                               # inside the window: done
    delta = delta * 2
    if delta > ASP_MAX: alpha = -INF; beta = INF
```

**Where it goes in Kestrel.**
- `search_root` (`alphabeta.rs:20-92`) takes `alpha` and `beta` as parameters instead of the fixed `(-INF, INF)` at `:42-43`, and stops the move loop when `score >= beta` (with `beta = INF` this never happens today).
- The loop above goes in `Searcher::iterate` (`mod.rs:300-329`), not in `Searcher::search`, so the browser path (`Session::step`, `session.rs:133`) gets it too. The previous score is a new `Searcher` field (`prev_score: Option<i32>`), set by every completed iteration and cleared by `reset_nodes` (`mod.rs:276-279`), so each `go` starts its first iterations with a full window.
- Root TT store (`alphabeta.rs:87-90`): only after the successful (inside the window) search; a failed attempt must not store an `Exact` root entry. Storing the failed attempt with the matching bound (`Lower` on fail high, `Upper` on fail low) is also correct.
- `root_best` and the PV: after a fail-low attempt the "best move" is just the move with the highest upper bound, so `root_best` should only be taken from a fail-high or a successful attempt. Reporting an `info` line is only done for the successful search (UCI `lowerbound`/`upperbound` lines are optional and not needed).
- Skill levels with noise (`alphabeta.rs:52-53`) want exact scores for every root move: keep the full window when `skill_noise() > 0`.
- Mate scores: when the previous score is a mate score, use the full window; the delta arithmetic near `MATE` is meaningless.
- Abort: if the search aborts during a re-search, `iterate` returns `None` as today, and the previous completed iteration stands. In the browser a slice cut repeats the whole depth including the aspiration loop; the TT keeps most of the work.
- PVS inside the tree is unchanged; only the root window narrows.

**First parameters.** `ASP_MIN_DEPTH = 4`, `ASP_DELTA = 25` cp (the wiki's typical range is a quarter to a half pawn, about 20 to 45 cp in Kestrel's scale), double `delta` after each failure, full window once `delta > 500`. **Alternative if the SPRT fails:** a wider start, `ASP_DELTA = 40`, growing by 1.5x instead of 2x; or start at depth 5.

**Tests.**
- Unit test: for a handful of positions, `iterate` at depths 1 to 8 with aspiration gives the same best move and the same exact score as a full-window search at the last depth (fail-soft scores can differ only when the search is unstable; pick quiet positions, or compare the move only).
- A position where the score jumps between iterations (a tactic that appears at depth 5) still returns the right move and score: this exercises fail high and re-search.
- Existing contract tests (`engine/tests/contract/search.rs`): mate in 1 and 2 still give `score mate N`, determinism and skill tests still pass.

**Risks.** Repeated re-searches when the score swings (each costs a full iteration at that depth); the doubling and the cut-over to a full window bound this. A wrong `Exact` root entry from a failed attempt would poison the next iteration's ordering. Mate scores around the window. The noise path must keep full windows.

## 2. Reverse futility pruning

**The idea.** Also called static null move pruning. At a node close to the horizon, if the static eval is already so far above beta that even a pessimistic margin keeps it there, assume the side to move would still beat beta after a real search and return at once. It is the standing-pat idea of quiescence moved a few plies up, and a cheap cousin of null move pruning (no search at all). The margin grows with depth, because more depth means more chances for the opponent to change things. The wiki mentions engines lowering the margin when the position is improving, and returning a value between eval and beta instead of the full eval.

```
if !pv_node && !in_check && excluded == NULL
   && depth <= RFP_DEPTH
   && |beta| < MATE_BOUND
   && static_eval - rfp_margin(depth, improving) >= beta:
    return static_eval            # first version; (static_eval + beta) / 2 is the alternative
```

**Where it goes in Kestrel.** In `negamax` right after the TT probe (`alphabeta.rs:149-164`) and before null move (`:166`). Needs the static eval at the node and `improving` (search stack above). Interactions:
- PV nodes and the root are never pruned (`pv_node` is already computed at `:149`).
- In check: no static eval and no pruning; the check extension has already raised `depth` at `:136-139`, so test `in_check` explicitly.
- Mate scores: the `|beta| < MATE_BOUND` guard keeps it from claiming a cutoff against a mate bound. The HCE eval cannot be a mate score, so the returned value is always a normal score.
- Null move sits right after it and covers the deeper nodes; RFP is the shallow, cheaper filter. sf_wisdom notes that the pruning methods overlap a lot, so the gain of each one depends on which others are there.
- TT: the returned value is not stored (the node returns before the store), which is the common practice; storing it as a `Lower` bound with the node's depth is an option for later.
- Singular extension's excluded search (upgrade 10) must skip RFP.

**First parameters.** `RFP_DEPTH = 6`, `rfp_margin = 80 * (depth - improving)` cp (the wiki quotes a constant multiple of depth, 150 per ply in its example; for Kestrel's eval scale a range of 60 to 120 per ply is a sensible window). Return `static_eval`. **Alternative:** `100 * depth` without the improving term and return `(static_eval + beta) / 2`; or limit to `depth <= 4`.

**Tests.**
- Unit test with a constructed searcher: a position a queen up at depth 2, non-PV window far below the eval, returns without searching children (node count of 1).
- Not applied: same position in check, at a PV window, or with `beta` a mate score.
- Mate in N contract tests still pass; add a mate-in-3 position to the search tests through the existing `assert_mate` helper (it proves the mate by brute force, so a wrong FEN is caught).
- Bench changes; record it.

**Risks.** Zugzwang-like and tactical positions where the side to move is "ahead" but must lose material: the depth limit keeps the damage local. Pruning near mate bounds (guarded). A too small margin at depth 5 to 6 prunes real threats; the alternative halves the risk with a smaller depth limit.

## 3. Futility pruning

**The idea.** The mirror image inside the move loop: at a node near the horizon, a quiet move that does not give check rarely changes the material balance, so if the static eval plus a generous margin cannot reach alpha, the move is skipped without searching it. Heinz (1998) applied this at frontier nodes (one ply left) and extended it to pre-frontier nodes (two plies left) with a larger margin: in the wiki's words the depth 1 margin stays below a minor piece and the depth 2 margin is "more like the value of a rook". The author's article reports that frontier margins of 2 to 4 pawns were safe in practice, a 6-pawn margin for the extended version in the 1997 tournament program, and 10% to 30% fewer nodes at fixed depths 8 to 12 with hardly any tactical loss. Heinz's version compares the material balance; modern engines use the full static eval and a margin that grows with depth, and sf_wisdom notes that the depth limit went up as evaluations got better. The wiki's exceptions: not in check, not for captures, promotions or checking moves, and not when alpha or beta are near mate.

```
in the move loop, before searching move m (not the first move):
if !pv_node && !in_check
   && depth <= FP_DEPTH
   && quiet(m) && !gives_check(m)
   && best > -MATE_BOUND                         # some move already searched, not being mated
   && static_eval + fp_margin(depth, improving) <= alpha:
    skip m                                        # optionally: best = max(best, static_eval + margin)
```

**Where it goes in Kestrel.** Inside the move loop of `negamax` (`alphabeta.rs:200-258`). Kestrel only knows `gives_check` after `make_move` (`:203-204`); the first version can make the move, test `b.in_check()`, and unmake when pruning. That costs a make and an unmake but keeps the code simple; a cheaper pre-move "gives check" test is a later refactor. A simpler variant used by many engines: once one quiet move is futile, set a `skip_quiets` flag and skip all remaining quiets (the ordering is by history, so later quiets are not better). Interactions:
- Pruned moves are not searched, so they must not be added to `quiets_tried` (no history malus for them).
- If every move is pruned, `best` stays `-INF`; the `best > -MATE_BOUND` guard (at least one move searched and not mated) prevents returning or storing `-INF`, and mate and stalemate are still detected because move generation (`:184-188`) runs before the loop.
- The TT move and killers come first in the ordering, so they are rarely pruned; the first move is never pruned.
- LMR still applies to moves that are not pruned.
- Singular extension's excluded search: futility is allowed there (it only skips moves), but keep it simple and let it run as usual.

**First parameters.** `FP_DEPTH = 5`, `fp_margin = 90 + 90 * depth` cp, plus one more depth step when improving (`90 + 90 * (depth + improving)`). Depth 1 gives 180 cp (a bit over two pawns, inside Heinz's frontier range), depth 2 gives 270. **Alternative:** Heinz's two-step form, depth 1 only with a 300 cp margin and depth 2 with 500 cp; or the `skip_quiets` variant with the same margins.

**Tests.**
- Unit test: a position where every quiet move loses to a strong threat is not affected (quiet defensive moves are not pruned when the eval is near alpha).
- Mate in N and the new mate-in-3 still found; a quiet mating move at depth 2 (a quiet move that mates, so it gives check) is never pruned because it gives check.
- Never returns `-INF`: a debug assertion at the TT store that `best > -INF`.

**Risks.** Quiet moves that create a threat (a fork set up, a discovered attack next move) are pruned near the horizon: the price of the technique, kept small by the depth limit. Using a stale eval in check (guarded). Stalemate positions where the only legal moves are quiet: if all are pruned the node would score badly; the "at least one move searched" guard prevents a wrong result.

## 4. Late move pruning

**The idea.** Also called move count based pruning. It combines futility pruning with the logic of late move reductions: with good ordering, quiet moves that come very late in the list at a shallow node almost never cut, so after a depth-dependent number of quiet moves, stop searching quiets at all. The threshold grows quickly with depth (sf_wisdom points out that a quadratic threshold limits itself: at higher depth it prunes almost nothing), and it is smaller when the position is not improving.

```
if !pv_node && !in_check && depth <= LMP_DEPTH
   && best > -MATE_BOUND
   && quiets_searched >= lmp_limit(depth, improving):
    skip remaining quiet moves (captures and promotions are still searched)
```

**Where it goes in Kestrel.** In the `negamax` move loop (`alphabeta.rs:200-258`), before `make_move`, for quiet moves only. Count quiets actually searched (`quiet_count` already exists at `:198`, `:254-257`, but it counts only up to 64 for the malus list; keep a separate counter). Because Kestrel orders by selection sort over the whole list (`ordering.rs:64-80`), "skip remaining quiets" is a `continue` for quiet moves; captures, which sort before quiets today, are unaffected (with SEE in upgrade 5, losing captures move behind the quiets and are still searched). Interactions:
- Depends on ordering quality, so its value grows with upgrades 6 to 8; it was placed fourth because it is simple and its gain shows quickly.
- Killers come before ordinary quiets, so they are counted but almost never pruned at the small depths.
- The first version prunes without a "gives check" test (prune before `make_move`); quiet checks at depth 1 to 3 that matter are usually found by the check extension one ply earlier, but this is a risk to watch.
- Not at PV nodes, not in check, not at the root.

**First parameters.** `LMP_DEPTH = 6`, `lmp_limit = 4 + depth * depth` when improving and `(4 + depth * depth) / 2` when not (depth 1: 5 or 2; depth 3: 13 or 6; depth 6: 40 or 20). **Alternative:** a linear limit `3 + 3 * depth` (improving) and `2 + 2 * depth` (not), or require `!gives_check` (make, test, unmake).

**Tests.** Unit test that a quiet-only position at depth 2 non-PV searches no more than `lmp_limit` quiets (count nodes or count recursive calls with a test hook). Mate in N contract tests and mate in 3. A stalemate trap position (the only safe moves are quiet and late in the order) still returns the right score at PV nodes.

**Risks.** Depends on good ordering; with poor history early in a search it prunes good moves. Zugzwang-heavy endgames with many quiet moves. Interaction with futility pruning: both prune quiets near the horizon, so the second one added gains less than it would alone.

## 5. Static exchange evaluation

**The idea.** SEE answers "if both sides keep capturing on this square with their cheapest attacker, and either side may stop when continuing would lose, what is the material result of this move?". It ignores pins and checks (a known inaccuracy), but it is cheap and good enough to separate good captures from bad ones. Uses: ordering (winning and equal captures before killers and quiets, losing captures after the quiets), quiescence (skip losing captures), and main search pruning (skip captures and quiet moves that lose too much material at shallow depth; the wiki describes linear margins for captures and quadratic ones for quiets).

The swap algorithm, in our own words: keep a list of gains. The first entry is the value of the piece captured. Then repeatedly: the side to move next picks its least valuable attacker of the square (pawn, knight, bishop, rook, queen, king), the gain at this step is the value of the piece just captured on the square minus the previous gain, the attacker is removed from the occupancy, and the attackers of the square are recomputed with the new occupancy, which reveals sliders that were behind it (x-rays). Stop when the side to move has no attacker. Then fold the list back from the end: each side keeps the better of "stop here" and "continue", which is a small negamax.

Kestrel only needs the threshold form `see_ge(move, threshold) -> bool` ("does this move win at least `threshold`?"), which can stop early and needs no list:

```
see_ge(b, m, t):
    to = m.to
    balance = value(captured(m)) - t            # en passant: a pawn; quiet move: 0
    if balance < 0: return false                 # even keeping the capture is not enough
    balance -= value(moving piece)               # assume we lose the moving piece
    if balance >= 0: return true                 # even losing it is fine
    occ = occupancy - from(m) (- captured pawn square for en passant) + to
    attackers = attackers_to(to, occ) & occ
    side = opponent
    loop:
        mine = attackers & side's pieces
        if mine is empty: break
        p = least valuable piece type in mine; remove one such piece from occ
        attackers = attackers_to(to, occ) & occ  # recompute: reveals x-rays
        side = other side
        balance = -balance - 1 - value(p)        # negamax step
        if balance >= 0:
            if p is a king and attackers & side's pieces is not empty:
                side = other side                # king may not capture into a defended square
            break
    return side != side to move of the original move
```

(The `- 1` makes the comparison strict so equal trades resolve the right way; the final test says "the side that ran out of good captures is the opponent".)

**Where it goes in Kestrel.**
- New file `engine/src/search/see.rs` with `see_ge(board: &Board, mv: Move, threshold: i32) -> bool` and a value table. It uses `Board::attackers_to(sq, occ)` (`engine/src/board/mod.rs:183-193`), which already takes an occupancy and so handles x-rays when called again with the reduced occupancy; `pieces`, `colors`, `piece_on`, `moved_piece`, `captured_piece` (`mod.rs:108-240`) and `Move::is_en_passant`, `promotion` (`engine/src/board/moves.rs:107`, `:131`). No per-frame array needed (the threshold form keeps one integer).
- Promotions, first version: treat any queen promotion as a good capture (skip SEE) and underpromotions as before (last). A later version adds the promotion gain.
- **5a, ordering** (`ordering.rs:37-45`): a capture with `see_ge(mv, 0)` keeps the "good capture" score above killers; a capture failing it gets a "bad capture" score below every quiet (e.g. `-500_000 + mvv_lva`), still above underpromotions. `OrderedMoves::new` already has the board.
- **5b, quiescence** (`qsearch.rs:51-73`): when not in check, skip a capture with `!see_ge(mv, 0)` before `make_move`. In check, search all evasions as today.
- **5c, main search pruning** (`alphabeta.rs` move loop): at non-PV nodes, not in check, `depth <= SEE_DEPTH`, `best > -MATE_BOUND`, not the TT move: skip a capture if `!see_ge(mv, -SEE_CAP * depth)` and a quiet move if `!see_ge(mv, -SEE_QUIET * depth * depth)`.
- Interactions: the TT move is never pruned; check extension and mate detection are unaffected because pruning happens per move after generation; LMP and futility already skip many quiets, so the quiet part of 5c gains less.

**First parameters.** Values for SEE only (not the eval): pawn 100, knight 300, bishop 300, rook 500, queen 900, king a large number (e.g. 20000). Ordering and quiescence threshold 0. Main search: `SEE_DEPTH = 6`, `SEE_CAP = 90` (captures losing more than 90 cp per ply are skipped), `SEE_QUIET = 20` (quiets losing more than `20 * depth^2`: 20, 80, 180 cp at depths 1 to 3). **Alternative:** in quiescence a small negative threshold (`-30`) so equal-ish trades with a positional point are kept; in the main search, captures only (drop the quiet part) or `SEE_CAP = 120`.

**Tests.** Hand-checked positions with the values above (each verified by playing the exchange out by hand; White to move in each):

| FEN | Move | SEE | Why |
|---|---|---|---|
| `4k3/8/8/3n4/4P3/8/8/4K3 w - - 0 1` | e4d5 | +300 | Pawn takes an undefended knight. |
| `4k3/8/2p5/3p4/8/8/8/3RK3 w - - 0 1` | d1d5 | -400 | Rook takes a pawn, pawn c6 retakes the rook: 100 - 500. |
| `1k1r4/1pp4p/p7/4p3/8/P5P1/1PP4P/2K1R3 w - - 0 1` | e1e5 | +100 | The e5 pawn has no defender. |
| `1k1r3q/1ppn3p/p4b2/4p3/8/P2N2P1/1PP1R1BP/2K1Q3 w - - 0 1` | d3e5 | -200 | NxP, NxN, RxN, BxR, QxB, QxQ (the h8 queen is an x-ray behind f6, the e1 queen behind e2). Gains 100, 200, 100, 400, -100, 1000 fold back to -200: White should not start. |
| `4k3/3r4/8/3p4/8/8/3R4/3RK3 w - - 0 1` | d2d5 | +100 | RxP, RxR, RxR: the d1 rook is an x-ray behind d2. |
| `4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1` | e5d6 (en passant) | +100 | Captured pawn is on d5, not d6; nothing defends d6. |
| `8/4k3/8/3pP3/8/8/8/4K3 w - d6 0 1` | e5d6 (en passant) | 0 | The black king takes back on d6 and nothing defends it. |
| `4k3/8/8/8/2p5/8/8/2N1K3 w - - 0 1` | c1d3 | -300 | A quiet move onto a square the c4 pawn attacks. |
| same | c1e2 | 0 | Quiet move to a square the opponent does not attack. |

For each, assert `see_ge(mv, v)` is true and `see_ge(mv, v + 1)` is false. The fourth and fifth rows are the x-ray cases; the third and fourth are well-known SEE examples, recomputed here with these values. Then: quiescence node count on the bench drops; mate in N contract tests and mate in 3 still pass; the ordering unit test (`ordering.rs:105-116`) gets a sibling with a losing capture ordered after a killer.

**Risks.** SEE ignores pins, checks and overloaded defenders, so some "losing" captures are actually winning (quiescence will miss them, the main search still finds them at depth). En passant occupancy (the captured pawn is not on the target square) and the king rule are the usual bugs; the table above covers both. Pruning by SEE in check must stay off. Each SEE call recomputes `attackers_to` a few times; it should cost far less than the nodes it saves, but measure nps.

## 6. History gravity

**The idea.** Plain history adds `depth^2` on every cutoff and never forgets; values grow without limit and old information dominates. Gravity changes the update to move each entry a fraction of the way towards a bound: a bonus on a value that is already high adds little, a bonus on a low value adds a lot. In the wiki's form `h += bonus - h * |bonus| / MAX`, which keeps every entry inside `[-MAX, MAX]` as long as `|bonus| <= MAX`, so no halving and no overflow are needed. The same update with a negative bonus (malus) punishes the quiet moves tried before the cutoff move. sf_wisdom stresses that the negative side is as useful as the positive one, and that history only becomes trustworthy enough for pruning decisions once it is bounded like this.

```
update(h, bonus):            # bonus in [-MAX, MAX]
    h += bonus - h * |bonus| / MAX

on a quiet beta cutoff by move m at depth d:
    b = history_bonus(d)
    update(history[side][m.from][m.to], +b)
    for q in quiets tried before m: update(history[side][q.from][q.to], -b)
```

**Where it goes in Kestrel.** `reward_quiet` (`alphabeta.rs:273-292`): replace the `+= bonus` / `-= bonus` and the halving block (`:279-291`) with the gravity update. The table type stays `[[[i32; 64]; 64]; 2]` in `Searcher` (`mod.rs:193`), values now bounded by `MAX`. This also closes review difference 7 (unbounded negative history). Ordering reads it unchanged (`ordering.rs:56`); the history range must stay below `KILLER_2` (`ordering.rs:11`), which `MAX = 16384` does. Ageing between searches: optional, e.g. divide all entries by 2 in `reset_nodes` (`mod.rs:276`); test separately. Only update on non-aborted searches (already true: `reward_quiet` runs before any abort return).

**First parameters.** `MAX = 16384`, `history_bonus(d) = min(150 * d, 1500)` (linear in depth with a cap, a common modern shape instead of `d^2`), malus the same size. **Alternative:** `min(16 * d * d, 1200)` (closer to Kestrel's current depth-squared weighting) or a malus at half the bonus.

**Tests.** Unit test of the update: starting from 0, many bonuses converge towards `MAX` and never exceed it; many maluses stay above `-MAX`; a bonus on `MAX - 1` stays at or below `MAX`. Unit test that `reward_quiet` raises the cutoff move and lowers the tried ones. Bench changes. SPRT gainer `[0, 10]`.

**Risks.** Integer rounding: `h * |bonus| / MAX` with `i32` is fine (`16384 * 1500` is far from overflow). Too large a bonus makes ordering jumpy (the last cutoff dominates). If history is later used in pruning (LMP, LMR), changes to its scale also change those thresholds, so keep `MAX` fixed once chosen.

## 7. Capture history

**The idea.** MVV-LVA orders captures by a fixed rule. Capture history learns which captures actually cause cutoffs, indexed by the moving piece, the target square and the captured piece type (the wiki's indexing). It uses the same gravity update as upgrade 6, with a bonus for the capture that cut and a malus for captures tried before the cutoff move. In ordering it refines MVV: the victim still matters most, the history breaks ties and reorders close cases.

```
capt_hist[moving piece 0..11][to 0..63][captured type 0..4]     # en passant: pawn

ordering score of a capture = GOOD/BAD_CAPTURE_BASE + 16 * value(victim) + capt_hist[...] / 16

on any beta cutoff at depth d (quiet or capture):
    if cutoff move is a capture: update(capt_hist[cutoff], +bonus(d))
    for each capture tried before it: update(capt_hist[c], -bonus(d))
```

**Where it goes in Kestrel.**
- New table in `Searcher` (`mod.rs:190-206`): `12 * 64 * 5` entries (3840 x `i32` = 15 KB), allocated with `vec!` or boxed. Cleared in `clear` (`mod.rs:245-249`).
- `negamax` move loop: keep a list of captures tried, like `quiets_tried` (`alphabeta.rs:197`), but small (e.g. 32 entries; captures rarely exceed that). At about 32 x 2 bytes this adds little to the 2 KB frame.
- Update next to `reward_quiet` at the cutoff (`alphabeta.rs:246-251`): today only quiet cutoffs reward anything; capture cutoffs need their own update, and a quiet cutoff also punishes the captures tried before it.
- Ordering (`ordering.rs:37-45`): `OrderedMoves::new` needs read access to the table (pass a reference like `history`). Combine with the SEE split from upgrade 5: SEE decides good or bad, the formula above orders within each group.
- Quiescence can use the same ordering (read only); updating from quiescence is not needed at first.

**First parameters.** Same gravity update and `MAX = 16384` as upgrade 6; bonus `min(120 * d, 1200)`; ordering weight `capt_hist / 16` (at most about 1000, which is less than the 1600 step between a pawn and a knight victim at `16 * value`, so history reorders only within roughly the same victim class). **Alternative:** weight `capt_hist / 8` so history may also overrule a small victim difference, or use the history to adjust the SEE threshold for good and bad captures.

**Tests.** Unit tests: the update bounds as in upgrade 6; ordering with a hand-set table puts a capture with high history before one with equal victim value and low history, and never before a capture of a much more valuable victim. Bench changes.

**Risks.** Little; table size is tiny. Forgetting to skip the update on abort. Mis-indexing en passant (captured piece is not on the target square: use pawn).

## 8. Continuation history

**The idea.** Ordinary history is the same everywhere in the tree. Continuation history asks a sharper question: how good is this quiet move as a reply to the move just played (one ply back), or as a follow-up to our own previous move (two plies back)? It generalises the countermove heuristic, which stored one natural reply per previous move (indexed by `[piece][to]` or `[from][to]` of that move); instead of one move, a full table of scores is kept per previous `(piece, to)`. The wiki lists variants looking from one up to six plies back; this plan uses one and two. sf_wisdom reports that continuation histories are worth much more than the main history in Stockfish, and that the combined history score is also used to reduce good quiet moves less and bad ones more in LMR.

```
cont[prev piece 0..11][prev to 0..63][piece 0..11][to 0..63]     # one table, used for both offsets

quiet ordering score = history[side][from][to]
                     + cont[stack[ply-1].moved][piece][to]
                     + cont[stack[ply-2].moved][piece][to]

on a quiet cutoff at depth d: gravity update of all three entries with +bonus(d),
and of all three for every quiet tried before it with -bonus(d)
(an offset whose stack entry is NONE, after a null move or above the root, is skipped)
```

**Where it goes in Kestrel.**
- Search stack (groundwork section): `stack[ply].moved` gives the previous `(piece, to)` index.
- Table: `12 * 64 * 12 * 64 = 589,824` entries. As `i16` that is about 1.2 MB, as `i32` about 2.4 MB. It **must** be heap allocated (`vec![0i16; N].into_boxed_slice()`), never built as an array value: `Searcher::new` building a 1.2 MB array on the stack would overflow wasm32's 1 MB stack. `i16` is enough with `MAX = 16384` gravity (the update never leaves the range). Cleared in `clear`.
- `reward_quiet` (`alphabeta.rs:273-292`) gets the stack entries and updates the two continuation entries next to the main history.
- Ordering (`ordering.rs:19-53`, quiet branch at `:56`): the score becomes the sum above. The signature `history: Option<&[[i32; 64]; 64]>` grows; a small struct of references (main history, the two continuation rows) keeps it readable. The two rows can be looked up once per node, then each quiet costs two array reads.
- **8a** ordering only, **8b** LMR: in the reduction (`alphabeta.rs:209-217`), `r -= clamp(score / LMR_HIST_DIV, -1, 1)` for quiet moves, using the same sum. This is a separate SPRT because it changes the tree shape, not only the order.
- Null move: the null move's frame has `moved = NONE`, so the child does not use a fake "previous move".
- Root (ply 0) has no previous move; ply 1 has only the one-ply entry.

**First parameters.** Same bonus as upgrade 6 (`min(150 * d, 1500)`), `MAX = 16384` for each table, equal weights for the three terms. For 8b, `LMR_HIST_DIV = 12000` with the adjustment clamped to one ply either way (Kestrel's LMR is only 1 or 2 plies today). **Alternative:** weight the two-ply term at half; for LMR, only reduce less for positive history and never more.

**Tests.** Unit tests: gravity bounds for `i16`; the stack entry after a null move is `NONE` and the update skips it; ordering with a hand-set continuation row prefers the move with the higher combined score. Memory check: `size_of::<Searcher>()` stays small (the big table is behind a pointer). The wasm build still passes `npm test` (bench equality native vs wasm) and the wasm memory grows by about 1.2 MB only.

**Risks.** Stack overflow on wasm if the table is ever created by value. `i16` overflow if the bonus or `MAX` grows past what fits (keep `MAX + |bonus| < 32767` during the update by computing in `i32`). sf_wisdom warns that update timing matters (for example only updating from searches that actually fail high); the first version keeps the simple "on cutoff" rule. LMR adjustment changes the bench and interacts with LMP; test 8b after 8a has passed.

## 9. Time management

**The idea.** Two cheap wins over a fixed soft limit, both from the wiki's Time Management page:
- **Do not start a depth that cannot finish.** Each iteration takes several times as long as the one before, so if more than about half of the target time is gone after an iteration, the next one almost certainly will not finish and its work is wasted (Kestrel throws away aborted iterations). Stop instead.
- **Best-move stability.** If the best move has not changed for several iterations, the answer is probably settled and time can be saved; if it keeps changing, or the score drops, spend more. The wiki mentions both the number of best-move changes and the share of nodes spent under the best move.

```
after each completed iteration:
    if best_move == previous best_move: stable += 1 else stable = 0
    scale = stability_factor(stable)              # > 1 when unstable, < 1 when stable
    if score < prev_score - DROP: scale *= DROP_FACTOR
    target = base_soft * scale                    # never above hard
    if elapsed >= target * NEXT_ITER_FRACTION: stop
```

**Where it goes in Kestrel.**
- A small `TimeManager` (new `engine/src/search/time.rs`) built from `Limits::time_budget` (`mod.rs:69-92`) with `update(it: &IterationResult) -> bool` ("start another iteration?"). Both drivers use it, so native and browser behave the same:
  - `Searcher::search` replaces the soft test at `mod.rs:380-382`.
  - `Session::step` replaces the soft test in `done = ...` at `session.rs:164`. A depth repeated after a slice cut is not a new iteration for the stability counter.
- `movetime` stays exact (no scaling, `mod.rs:73-75`); `go depth`, `go nodes` and `go infinite` are unaffected.
- The hard limit (`mod.rs:85-89`) stays as the abort; only the soft decision changes.
- Node fraction (alternative below) needs a per-root-move node count in `search_root` (`alphabeta.rs:49-86`): nodes before and after each root move.
- Aspiration windows (upgrade 1) interact: an iteration with several re-searches takes longer; the "half the time gone" rule still uses elapsed time, so it adapts.

**First parameters.** `NEXT_ITER_FRACTION = 0.5`. Stability factor by consecutive unchanged iterations: 0 changes-free iterations 1.4, 1: 1.2, 2: 1.0, 3: 0.9, 4 or more: 0.8. Score drop: `DROP = 30` cp from the previous iteration gives `DROP_FACTOR = 1.2`. Base soft target unchanged at first, so only the decision rules are tested; changing the base allocation (e.g. `time / 25 + 3 * inc / 4`) is a separate SPRT. **Alternative:** node fraction instead of the stability counter, `scale = 1.5 - fraction_of_root_nodes_on_best_move` clamped to `[0.6, 1.4]`, or `NEXT_ITER_FRACTION = 0.6`.

**Tests.** Unit tests of `TimeManager` with fake iteration results and times (no clock): stable moves end earlier, changing moves later, the target never exceeds the hard limit, `movetime` is untouched. The existing unit test `time_budget` (`mod.rs:449-471`) may need its expected values updated only if the base allocation changes (it is a unit test, not a contract test; say why in the commit). Contract tests `go movetime 200 finishes in time` and the clock-based `go` in `engine/tests/contract/uci_protocol.rs` must pass unchanged. The browser `sliced_search_matches_the_plain_search` test (`session.rs:240`) checks both drivers agree.

**Risks.** Time losses if the scale can push past the hard limit (clamp). Wasm slices: the session decides only between slices, so the effective stop time can be one slice (up to 240 ms, `session.rs:20`) late; keep the hard limit as the backstop. The SPRT at 8+0.08 measures this well, but a change tuned there may behave differently at the site's longer time controls.

## 10. Singular extensions

**The idea.** Some positions have exactly one good move; if the search is shallow there, a deep tactic behind that single move can be missed. Anantharaman, Campbell and Hsu (1988) proposed extending such "singular" moves. The modern, cheaper form uses the TT: if the TT says the TT move scored well (a lower bound or exact, from a search almost as deep as now), search all *other* moves at about half the depth against a window somewhat below that score. If none reaches it, the TT move is singular and gets one extra ply. Related ideas: **multi-cut** (Björnsson), the opposite conclusion: if the reduced search shows that alternatives also beat beta, the node will fail high anyway and can be cut; **double extensions**, extending by two plies when the alternatives fall far below; and **negative extensions**, reducing the TT move when the alternatives also look good. The wiki warns that too many extensions cause search explosions, and sf_wisdom notes that double extensions needed a hard limit on how many may stack up along a path.

```
at a node, before the move loop (first version):
if ply > 0 && depth >= SE_DEPTH && excluded == NULL
   && tt_move != NULL && tt.depth >= depth - 3
   && tt.bound in {Lower, Exact} && |tt.score| < MATE_BOUND
   && ply < 2 * root_depth:
    s_beta  = tt.score - SE_MARGIN * depth
    s_depth = (depth - 1) / 2
    stack[ply].excluded = tt_move
    v = search(same node, s_depth, s_beta - 1, s_beta)      # null window, tt_move excluded
    stack[ply].excluded = NULL
    if aborted: return 0
    if v < s_beta: extension for tt_move = 1
    # later: elif s_beta >= beta: return s_beta              (multi-cut)
    # later: v < s_beta - DOUBLE_MARGIN and double count low: extension 2
```

**Where it goes in Kestrel.**
- `negamax` (`alphabeta.rs:110-269`): the excluded search is a recursive call to `negamax` at the same `ply` with the excluded move in `stack[ply].excluded`. Inside a node with an excluded move: skip the TT cutoff (`:153-164`), skip RFP and null move (`:166-182`), skip the TT store (`:267`), and skip the excluded move in the loop. Also skip SE itself (no nested SE at the same node).
- The extension is added to `new_depth` (`:205`) for the TT move only. It combines with the check extension, which is applied at node entry (`:136-139`): a singular checking move can get both, which the `ply < 2 * root_depth` guard and `MAX_PLY` (`:143-145`) bound.
- The TT stores the node's depth after the check extension today (review section 9); sf_wisdom notes that strong engines store the depth without extensions. Not needed for the first version, but keep it in mind when reading `tt.depth >= depth - 3`.
- The excluded search writes `pv_len[ply]` and the PV row; the move loop rebuilds them afterwards (`pv_len[ply] = ply` is set at node entry, `:120`, so reset it again after the excluded search).
- Needs `root_depth` available in `Searcher` (set in `iterate`).
- Stack: the excluded search adds a second frame at the same ply, about 2 KB each. Even if every ply ran one, 127 plies x 2 frames x 2 KB is about 0.5 MB, inside wasm32's 1 MB but not by much; keep the frame from growing (no new large arrays) before this lands.
- Interacts with the TT fail-low fix (in progress): a TT move that survives fail-low nodes is more often the real best move, which makes SE more reliable.

**First parameters.** `SE_DEPTH = 8`, `tt.depth >= depth - 3`, `SE_MARGIN = 2` cp per ply (`s_beta = tt.score - 2 * depth`, so 16 cp at depth 8, 40 cp at depth 20), `s_depth = (depth - 1) / 2`, extension of exactly one ply, no multi-cut, no double or negative extensions. **Alternative:** `SE_DEPTH = 6` with `SE_MARGIN = 3`; or add multi-cut (return `s_beta` when `s_beta >= beta`) as the second SPRT, since it often brings a large part of the gain.

**Tests.** Unit tests: the excluded search never returns the excluded move as best (check `pv_table[ply][ply]`); a node with an excluded move does not store to the TT (probe before and after). Mate in N contract tests and the new mate in 3. Deterministic node count. A depth 12 to 14 search on the bench positions does not blow up (node count within a sane factor of the version without SE).

**Risks.** Search explosion from stacked extensions (guarded by depth, the `ply < 2 * root_depth` test and `MAX_PLY`). A wrong TT cutoff or store inside the excluded search corrupts the real node's entry. Mate scores as `tt.score` (excluded by the guard). Cost: at depth 8 and below the excluded searches are a large share of the work; at Kestrel's 8+0.08 depths, `SE_DEPTH = 8` may rarely trigger, so the SPRT might be inconclusive rather than negative.

## Build order and dependencies

0. **Search stack and static eval per node** (refactor, non-regression SPRT): needed by 2, 3, 4, 8 and 10.
1. **Aspiration windows**: independent; touches `search_root` and `iterate` only.
2. **Reverse futility pruning**: needs 0 (static eval, `improving`).
3. **Futility pruning**: needs 0.
4. **Late move pruning**: needs 0; benefits from better ordering, so retune after 6 to 8.
5. **SEE** in three SPRTs: 5a ordering, 5b quiescence, 5c main search pruning. Independent of the others; LMP's "captures are still searched" assumes 5a's bad-capture ordering only for what comes after quiets.
6. **History gravity**: independent; replaces the halving and fixes review difference 7. Its `MAX` and bonus are reused by 7 and 8.
7. **Capture history**: needs 6 (update rule); best after 5a (SEE decides good or bad, history orders within).
8. **Continuation history**: needs 0 (`moved` per ply) and 6; 8a ordering, then 8b LMR.
9. **Time management**: independent of the search; touches `mod.rs` and `session.rs`.
10. **Singular extensions**: needs 0 (`excluded` per ply), benefits from the TT fail-low fix; last because it is the most complex and its gain shows mostly at depth.

Each step: tests first, `cargo fmt`, `clippy`, `cargo test`, new `Bench:`, SPRT against the current best build, result recorded in `docs/RESULTS.md`, kept only if it passes.

## Links

- Aspiration Windows: https://www.chessprogramming.org/Aspiration_Windows
- Reverse Futility Pruning: https://www.chessprogramming.org/Reverse_Futility_Pruning
- Futility Pruning (incl. Extended Futility Pruning and Move Count Based Pruning): https://www.chessprogramming.org/Futility_Pruning
- Late Move Pruning (404 when fetched, not read): https://www.chessprogramming.org/Late_Move_Pruning
- Heinz, "Extended Futility Pruning", author's HTML version: http://people.csail.mit.edu/heinz/dt/node18.html (sections node24, node27, node31 read)
- Static Exchange Evaluation: https://www.chessprogramming.org/Static_Exchange_Evaluation
- SEE - The Swap Algorithm: https://www.chessprogramming.org/SEE_-_The_Swap_Algorithm
- History Heuristic: https://www.chessprogramming.org/History_Heuristic
- Capture History (404 when fetched, not read): https://www.chessprogramming.org/Capture_History
- Counter Move History (404 when fetched, not read): https://www.chessprogramming.org/Counter_Move_History
- Countermove Heuristic: https://www.chessprogramming.org/Countermove_Heuristic
- Time Management: https://www.chessprogramming.org/Time_Management
- Singular Extensions: https://www.chessprogramming.org/Singular_Extensions
- kevlu8, "The gruelling road to 2800 Elo" (HTTP 403 when fetched, not read in this step): https://lichess.org/@/kevlu8/blog/the-gruelling-road-to-2800-elo/7xyxsA3T
- sf_wisdom: https://rentry.co/sf_wisdom
