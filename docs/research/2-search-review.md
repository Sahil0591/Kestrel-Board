# v3 step 2: search foundations and a review of Kestrel's search

Reading plan step 2 of the v3 roadmap: read the classic sources for each technique Kestrel already has, then check `engine/src/search/` against them. Nothing is changed by this step; the fixes it finds are listed at the end and each one gets its own SPRT later.

Code was reviewed on branch `v3-search` at commit `02e172e`. Line numbers below refer to that commit.

## What was read

| Foundation | Read | Notes |
|---|---|---|
| Knuth and Moore (1975), "An Analysis of Alpha-Beta Pruning", *Artificial Intelligence* 6(4) | Wiki pages "Alpha-Beta" and "Donald Knuth" | The wiki links an open PDF (it-sudparis.eu), but the host did not resolve when fetched, so the paper itself was not read. |
| Reinefeld (1983), NegaScout | Wiki pages "NegaScout" and "Principal Variation Search" | The open copy the wiki links (top-5000.nl) now serves an unrelated site. Paper not read. |
| Zobrist (1970), hashing technical report | Wiki pages "Zobrist Hashing" and "Transposition Table" | The University of Wisconsin PDF failed with a certificate error. Paper not read. |
| Donninger (1993), "Null Move and Deep Search" | Wiki page "Null Move Pruning" | No open copy is linked; paywalled ICCA Journal article. Paper not read. |
| LMR, quiescence, killers, history, check extensions, mate distance pruning, iterative deepening | The wiki page for each | |
| Repetition handling inside search | Wiki page "Repetitions" | Added because several findings depend on it. |

So every statement about "the source" below comes from the Chess Programming Wiki's description of the paper or technique, not from the papers directly.

## Kestrel in one paragraph

Kestrel runs iterative deepening (`engine/src/search/mod.rs:334`) over a fail-soft negamax alpha-beta with principal variation search (`engine/src/search/alphabeta.rs:110`), a quiescence search over captures and queen promotions (`engine/src/search/qsearch.rs:7`), a one-slot-per-index transposition table (`engine/src/search/tt.rs`), two killers per ply and a `[side][from][to]` history table (`engine/src/search/mod.rs:192-193`), check extension, mate distance pruning, null move pruning and a simple two-step late move reduction. There are no aspiration windows, no futility or reverse futility pruning, no static exchange evaluation and no TT in quiescence. The evaluation (`engine/src/eval/hce.rs:207-217`) is PeSTO material plus piece-square tables, tapered, from the side to move's view, plus a 10 cp tempo bonus; it can never come near the mate range (`MATE = 32000`, `MATE_BOUND = MATE - 128`, `engine/src/search/mod.rs:24-30`).

## 1. Alpha-beta (Knuth and Moore 1975)

**The idea.** Minimax visits every node. Alpha-beta carries a window `(alpha, beta)`: alpha is what the side to move is already guaranteed elsewhere, beta is the most the opponent will allow. As soon as one move scores `>= beta` the rest of the node's moves cannot matter (the opponent will avoid this node), so they are skipped. In negamax form:

```
search(pos, depth, alpha, beta):
    if depth == 0: return eval(pos)
    best = -inf
    for each move m:
        score = -search(pos after m, depth - 1, -beta, -alpha)
        if score > best: best = score
        if score > alpha: alpha = score
        if alpha >= beta: break            # cutoff
    return best                            # fail-soft: may lie outside the window
```

Knuth and Moore showed that with perfect ordering the tree shrinks to about `b^ceil(d/2) + b^floor(d/2) - 1` leaves instead of `b^d`, and named the three node types that later became PV, CUT and ALL nodes. Returning `best` rather than clamping to the window ("fail-soft") keeps extra information and is generally preferred.

**Kestrel today.** `negamax` is fail-soft negamax (`engine/src/search/alphabeta.rs:195-268`): `best` starts at `-INF`, alpha rises on improvement (`:243-245`), the loop breaks on `score >= beta` (`:246-251`), and `best` is returned even when outside the window (`:268`). Matches the source.

## 2. Principal variation search / NegaScout (Reinefeld 1983)

**The idea.** With good ordering the first move is usually best. So search the first move with the full window, and every later move only with a null window `(alpha, alpha + 1)`, which merely proves "not better than alpha". If a null-window search unexpectedly returns a score above alpha (and below beta), the move might be the new best and is searched again with the full window. NegaScout and PVS expand the same tree; NegaScout re-searches with `(score, beta)` instead of `(alpha, beta)`. At non-PV nodes the window is already null, so no re-search is needed there (the wiki writes the condition as `score > alpha && beta - alpha > 1`, or `score > alpha && score < beta`).

**Kestrel today.**
- Interior nodes: first move (`index == 0`) full window (`engine/src/search/alphabeta.rs:206-207`); later moves null window (`:218-226`); full-window re-search only if `s > alpha && s < beta` (`:230-232`). At non-PV nodes `beta = alpha + 1`, so the second condition is never true there. Matches the source.
- Root: first move full window, later moves null window, re-search on `s > alpha` (`engine/src/search/alphabeta.rs:52-61`). Beta is `+INF` at the root so `s < beta` is implied. At skill levels with noise every root move gets a full window on purpose (`:52-53`).

## 3. Zobrist hashing and the transposition table (Zobrist 1970)

**The idea.** Give every (piece, square) pair, the side to move, each castling state and each en passant file a random 64-bit number. The position key is the XOR of the numbers that apply. Because XOR undoes itself, a move updates the key with a handful of XORs. The wiki's convention: hash the en passant file only when an en passant capture is actually possible, so positions that are really the same get the same key.

The transposition table stores, per key: a verification signature, the best or refutation move, the draft (remaining depth), the score, the bound type (exact, lower, upper) and an age. A stored score may end the search of a node when its draft is at least the current depth and the bound fits: exact always, lower bound when `score >= beta`, upper bound when `score <= alpha`. Strong engines skip these cutoffs at PV nodes to keep the PV and the search stable. The stored move is the most valuable part: it is searched first. Mate scores must be stored relative to the node (distance from the node, not from the root) and converted back when probed at another ply.

**Kestrel today.**
- Keys: fixed-seed splitmix64 at compile time (`engine/src/board/zobrist.rs:27-69`); 12 x 64 piece keys, one side key (XORed when Black moves), 16 castling keys indexed by the full rights combination (empty set is 0), 8 en passant file keys (`engine/src/board/zobrist.rs:15-25`).
- En passant is hashed only when a pawn of the side to move attacks the en passant square (`engine/src/board/mod.rs:307-314`), the Polyglot style "pseudo-legally capturable" rule. Incremental updates remove the old file with the old side's test before the move (`engine/src/board/mod.rs:395-398`) and add the new file with the new side's test after the side flips (`:441-449`); from-scratch hashing uses the same test (`:317-332`), so both agree. Castling XORs the old and the new combination key (`:424-429`). Null move clears the en passant key and flips the side key (`:513-523`). The contract test `engine/tests/contract/zobrist.rs` checks incremental against from-scratch over random playouts that include null moves.
- Table: one slot per index, the index is a multiply-high of the full key (`engine/src/search/tt.rs:108-110`), the full 64-bit key is stored for verification (`tt.rs:25-33`, `:115`).
- Mate scores: stored as `score + ply` / `score - ply` and read back as the inverse (`engine/src/search/tt.rs:55-74`). Correct, and pinned by the unit test `tt.rs:214-219`. The score is clamped to `i16` (`tt.rs:145`); the largest stored mate value is `MATE + 127 = 32127`, which fits.
- Cutoffs: only at non-PV nodes, only when `e.depth >= depth`, with the usual bound test, fail-soft return of the stored score (`engine/src/search/alphabeta.rs:149-164`). Matches the source.
- Replacement: replace if the slot is empty, holds the same key, belongs to an older search, or the new draft is at least as deep (`engine/src/search/tt.rs:137`). The age advances once per `go` (`engine/src/search/mod.rs:276-279`, `tt.rs:103-105`). An existing move is kept only when the new move is null (`tt.rs:141`, `:144`).
- TT move in ordering: scored above everything else (`engine/src/search/ordering.rs:35-36`). Only moves in the legal move list can match, so a stale or colliding TT move is harmless.
- Store: after the move loop with `Lower`, `Exact` or `Upper` by comparing `best` against beta and the original alpha (`engine/src/search/alphabeta.rs:260-267`); the root stores an exact entry for the root position after each completed iteration (`:87-90`). Quiescence neither probes nor stores.

## 4. Null move pruning (Donninger 1993)

**The idea.** Passing is almost always worse than the best real move. So if the side to move passes and a reduced-depth search still fails high against beta, the real moves will too, and the node can be cut. Donninger made the reduced depth `depth - 1 - R` with `R` around 2 and allowed it recursively; Heinz later made R adaptive (larger at higher depth). Do not use it when in check (passing would be illegal), in zugzwang-prone positions (pawn endings, little material), twice in a row, or at PV nodes. Many engines also require the static eval to be at least beta. A verification search can catch zugzwang failures, though its practical gain is reported as small.

**Kestrel today** (`engine/src/search/alphabeta.rs:166-182`): conditions are `allow_null` (the child of a null move gets `false`, so no two nulls in a row), not a PV node, not in check, `depth >= 3`, `beta` not a mate score, the side to move has a piece other than pawns and king, and `eval >= beta`. `R = 2 + depth / 6`, child depth `depth - 1 - R` with a null window `(-beta, -beta + 1)`. A fail-high returns `beta` if the score is a mate score, otherwise the score. No verification search. The null move itself increments the fifty-move counter and resets `plies_from_null`, so repetition detection never looks across a null move (`engine/src/board/mod.rs:517-518`, `:282-289`). This matches the source closely.

## 5. Late move reductions

**The idea.** With good ordering, moves late in the list rarely matter. Search them with less depth; if the reduced search beats alpha anyway, search again at full depth. Usually not reduced: shallow depths, captures and promotions, moves while in check or giving check, killers, and the first few moves; PV nodes are often reduced less. Modern reductions grow with the log of depth and of move number.

**Kestrel today** (`engine/src/search/alphabeta.rs:209-233`): reduce by 1 from the fourth move (`index >= 3`), by 2 from the ninth (`index >= 8`), when `depth >= 3`, the move is quiet (not a capture, not a promotion), the side to move is not in check and the move does not give check. Same rule at PV and non-PV nodes, and killers are reduced like any other quiet move. Re-search: if the reduced null-window search beats alpha, repeat it at full depth with the null window (`:227-229`), then the PVS full-window re-search (`:230-232`). This is the classic scheme.

## 6. Quiescence search

**The idea.** At depth zero, keep searching "noisy" moves so the evaluation is never taken in the middle of an exchange. The side to move may "stand pat" on the static eval (it is not forced to capture), which gives a lower bound and an immediate cutoff when `eval >= beta`. In check there is no stand pat; all evasions are searched. Most engines search only captures (some add checks with a limit), and keep the tree small with MVV-LVA ordering, SEE (skip losing captures) and delta pruning (skip captures that cannot lift the score near alpha even with a margin).

**Kestrel today** (`engine/src/search/qsearch.rs`): insufficient material is a draw (`:28-30`); in check, all legal evasions, mate if none (`:35-43`); otherwise stand pat with fail-soft return (`:45-50`), then captures (including en passant) and queen promotions (`:51`, `engine/src/movegen.rs:132-138`), ordered by MVV-LVA (`qsearch.rs:54`). No checks, no SEE, no delta pruning, no TT, no repetition test. Correct for a basic quiescence; the missing pruning is planned for step 3 (SEE is upgrade 5 in `docs/research/0-approach.md`).

## 7. Killer heuristic

**The idea.** A quiet move that caused a beta cutoff at a given ply often refutes the sibling positions at the same ply too. Keep two (or three) distinct quiet killers per ply, ordered after the TT move and good captures. Some engines clear the killers two plies down before searching children, or between searches.

**Kestrel today.** Two killers per ply for plies `0..=MAX_PLY` (`engine/src/search/mod.rs:224`), shifted on a quiet beta cutoff when the new move differs from slot 0 (`engine/src/search/alphabeta.rs:273-278`), ordered after captures and queen promotions (`engine/src/search/ordering.rs:51-54`). Killers are only cleared by `ucinewgame` (`engine/src/search/mod.rs:245-249`), so they carry over between iterations (useful) and between moves of a game (stale, see difference 6).

## 8. History heuristic

**The idea (Schaeffer 1983).** Count how often a quiet move (indexed `[from][to]` or `[piece][to]`) causes cutoffs anywhere in the tree, weighted by depth squared, and order the remaining quiet moves by this count. Quiet moves tried before the cutoff move get a penalty. Values must not saturate: older engines halve or clear the table, modern ones use "gravity" so each update moves the value toward a clamped maximum.

**Kestrel today.** `history[side][from][to]` (`engine/src/search/mod.rs:193`); on a quiet cutoff the move gets `+min(depth^2, 400)` and every quiet tried before it in that node gets the same value subtracted (`engine/src/search/alphabeta.rs:279-284`). When the rewarded entry passes 100,000 in absolute value the whole side's table is halved (`:285-291`). Not aged between moves; cleared only by `ucinewgame`. History is used for quiet moves after the killers (`engine/src/search/ordering.rs:56`). Gravity is upgrade 6 of step 3.

## 9. Check extension

**The idea.** Forcing lines should not stop at the horizon. Extend by one ply either when a move gives check or when a node is entered in check; the second form also stops the search from dropping into quiescence while in check. Some engines skip the extension for checks that lose material (negative SEE). Extensions need limits to avoid explosions.

**Kestrel today.** Extends at node entry when in check (`engine/src/search/alphabeta.rs:136-139`), before the `depth <= 0` test, so a node in check at the horizon gets a real one-ply search instead of quiescence (`:140-142`). The extended depth is what the TT stores. No SEE condition, no cap except `MAX_PLY` (`:143-145`). Matches the "evading check" form.

## 10. Mate distance pruning

**The idea.** At distance `ply` from the root, the best possible result is to mate on the next ply and the worst is to be mated right here. So beta can be lowered to `MATE - ply - 1` and alpha raised to `-MATE + ply`; if the window closes, no line through this node can change the result.

**Kestrel today** (`engine/src/search/alphabeta.rs:129-134`): exactly that, after the draw checks and before everything else, at every non-root node. Matches the source (the wiki's version bounds beta by `MATE - ply`, Kestrel's `MATE - ply - 1` is one tighter and still safe because a mate cannot be delivered at the current ply).

## 11. Iterative deepening

**The idea.** Search depth 1, then 2, then 3, and so on until time runs out. The shallow iterations are cheap and fill the TT, killers and history, so deeper ones are ordered well; and there is always a finished answer. When an iteration is cut off, fall back to the last finished one; some engines also accept a root move from the unfinished iteration if it was fully searched and beat the previous best (and, by searching the previous best first, they make that safe).

**Kestrel today.** `Searcher::search` loops `depth = 1..=max_depth` (`engine/src/search/mod.rs:365-391`): every completed iteration replaces the result; a new iteration is not started after the soft limit (`:380-382`); an aborted iteration (`iterate` returns `None`, `:314-316`) ends the search and its score is never used. Its partial best move is only used when no iteration finished at all (`:384-388`). The browser driver does the same in time slices and repeats an iteration from scratch when a slice cuts it off (`engine/src/session.rs:140-173`, `:191-195`). The abort path is clean: `should_stop` (`engine/src/search/mod.rs:409-419`) sets `aborted`, every caller returns right after `unmake` without storing to the TT or touching killers and history (`engine/src/search/alphabeta.rs:175-177`, `:236-238`, `engine/src/search/qsearch.rs:59-61`), and the root stores only when not aborted (`alphabeta.rs:87`). No aspiration windows (expected; upgrade 1 of step 3).

## 12. Other things checked

- **Draws inside search** (`engine/src/search/alphabeta.rs:126-128`): fifty-move counter `>= 100`, any earlier occurrence of the position, or insufficient material, all scored 0. Repetition looks back only `min(halfmove clock, plies since the last null move)` plies, in steps of two from 4 (`engine/src/board/mod.rs:282-289`), so it stops at the last irreversible move and never crosses a null move. Positions before the root count (the `position ... moves` history is kept on the board, `engine/src/uci.rs:187`). The root itself is never scored as a draw.
- **Move ordering** (`engine/src/search/ordering.rs:34-57`): TT move, then every capture by MVV-LVA (`victim * 10 + 5 - attacker`, queen-promoting captures +100), then quiet queen promotions, then killer 1, killer 2, then history; underpromotions last. Picked by selection sort (`:64-80`).
- **UCI mate scores** (`engine/src/search/mod.rs:106-114`): `MATE - score` plies converted to `(plies + 1) / 2` moves for the winning side and `-plies / 2` for the losing side. Correct and pinned (`mod.rs:440-447`, `engine/tests/contract/search.rs:52-81`).
- **Ply limit and stack**: `MAX_PLY = 128`; negamax and quiescence return the static eval at `ply >= 127` (`alphabeta.rs:143-145`, `qsearch.rs:31-33`); all per-ply arrays have at least 128 entries. A negamax frame holds a 256-move list (about 0.5 KB), 256 ordering scores (1 KB) and 64 tried quiets, so about 2 KB; 127 plies need roughly 250 KB of stack. The native search runs on a scoped thread with Rust's default 2 MB stack (`engine/src/uci.rs:291`); `wasm32-unknown-unknown` defaults to 1 MB. Safe today, but worth remembering before adding large per-frame arrays.
- **Time** (`engine/src/search/mod.rs:69-92`): soft `time / movestogo(<=30) + inc / 2`, hard a third of the clock; clock and stop flag polled every 2048 nodes, node limit every node (`:409-419`).

## What the contract tests already pin

- `engine/tests/contract/search.rs`: mates in 1 and 2 found with the right `score mate N` and a move that keeps the mate; never an illegal move over 200 random positions; same position and depth give the same move, score and node count; insufficient material and fifty-move positions score 0; skill levels are deterministic. The "repetition" part of `detects_draws` only checks `Board::repetition_count`, not that the search scores a repetition as 0.
- `engine/tests/contract/zobrist.rs`: incremental hash equals from-scratch hash after every make, unmake and null move in random playouts; transpositions hash equal; FEN round trips.
- `engine/tests/contract/uci_protocol.rs`: `go depth`, `go movetime` finishing in time, `stop` ending `go infinite`, `isready` while searching, mate and stalemate giving `bestmove (none)`, skill and node limits, clock-based `go`.
- `engine/tests/contract/perft.rs`: move generation.

Any fix below must keep all of these passing, and determinism (`same_position_and_depth_give_the_same_result`) means every change needs a new `Bench:` number in its commit.

## Differences and suspected bugs

No correctness bug of the "wrong move or wrong score in normal positions" kind was found. The core pieces (mate score conversion, TT bounds and PV-node handling, PVS and LMR re-search conditions, abort handling, null move guards, hashing) all match the sources. What follows are smaller correctness corner cases and strength differences.

1. **The TT move is overwritten at fail-low (ALL) nodes.**
   - Code: after the loop, `best_move` is the move with the highest fail-soft score even when every move failed low, and it is stored with `Bound::Upper` (`engine/src/search/alphabeta.rs:240-242`, `:260-267`). `Tt::store` keeps an older move only when the new one is null (`engine/src/search/tt.rs:141`, `:144`), which never happens from `negamax`. Replacement also always wins for the same key (`tt.rs:137`).
   - Source: at an ALL node no move is known to be best; the upper bounds of the children are not comparable in a meaningful way. The TT page stresses that the hash move is the most valuable thing in an entry. The usual practice is to store no move (or keep the previous one) at ALL nodes.
   - Why it matters: a good move from an earlier, deeper visit (often a cut move from the previous iteration) is replaced by an arbitrary one, which worsens ordering when the node is later a CUT node. Strength loss.
   - Confidence: high that the behaviour is as described; medium on how much it costs.
   - Fix: when `bound == Bound::Upper`, pass `Move::NULL` to `store` so the existing move of the same position survives (the `keep_move` path already exists).

2. **A single earlier occurrence before the root counts as a draw.**
   - Code: `is_repetition` is `repetition_count() > 0` and is tested at every non-root node (`engine/src/board/mod.rs:293-295`, `engine/src/search/alphabeta.rs:126`), and the count includes game positions before the root.
   - Source: the Repetitions page describes two schools. Scoring the first repetition as a draw is common and safe inside the tree (the side that repeated could repeat again). For a position that occurred once in the game before the root, it is not yet a draw: the opponent can vary. Some engines therefore need a twofold repetition inside the tree, or a threefold count when the earlier occurrences are before the root.
   - Why it matters: when Kestrel is worse it may steer into a position seen once before, "believing" it is a draw, and the opponent simply plays on; when it is better it may avoid a harmless transposition. Small strength loss in long shuffling games; never an illegal or crashing result.
   - Confidence: medium (behaviour is certain; whether the alternative gains Elo for Kestrel needs a test).
   - Fix: return a draw if the earlier occurrence is inside the search tree (`k <= ply`), or if there are two earlier occurrences overall. This needs `negamax` to pass `ply` to the repetition test.

3. **The fifty-move rule is applied before checking for mate.**
   - Code: `halfmove_clock() >= 100` returns 0 at node entry (`engine/src/search/alphabeta.rs:126`) before legal moves are generated, so a mate delivered by the move that made the counter reach 100 is scored as a draw.
   - Source: under the FIDE rule cited on the Repetitions page, a checkmate on the last move takes precedence over the move-count draw.
   - Why it matters: correctness corner case; affects only positions with the counter at 99, which is rare in practice. Harmless for Elo, but it can misreport a forced mate as a draw.
   - Confidence: high.
   - Fix: when the counter is at least 100 and the side to move is in check, generate legal moves first and return the mate score if there are none, otherwise 0. Add a test with a mate-in-one at halfmove 99.

4. **Killer moves get reduced by LMR.**
   - Code: the LMR test only asks for a quiet move at index 3 or later (`engine/src/search/alphabeta.rs:209`). Index counts the TT move and every capture before the killers, so killers are routinely reduced in positions with several captures.
   - Source: the LMR page lists killers among the moves commonly not reduced. Killers are the quiet moves most likely to cut.
   - Why it matters: a killer that would cut at full depth may fail low at reduced depth (no re-search then), losing a refutation. Strength loss, probably small.
   - Confidence: medium.
   - Fix: skip the reduction (or reduce by one less) when the move equals `killers[ply][0]` or `[1]`. A later, more general version is a reduction table indexed by depth and move number with adjustments, which is a step 3 topic.

5. **LMR reduces PV nodes as much as non-PV nodes.**
   - Code: no `pv_node` term in the reduction (`engine/src/search/alphabeta.rs:209-217`).
   - Source: the LMR page lists PV nodes among those reduced less or not at all.
   - Why it matters: slightly less accurate PV, slightly more re-searches. Small strength difference, could go either way.
   - Confidence: low on the Elo effect.
   - Fix: reduce by one less at PV nodes; test as part of the step 3 LMR rework rather than on its own.

6. **Killers are never cleared or shifted between moves of a game.**
   - Code: `killers` survive across `go` commands; only `ucinewgame` clears them (`engine/src/search/mod.rs:245-249`). After one move pair, the killers stored for ply `p` belong to positions that are now at ply `p - 2`.
   - Source: the Killer page does not mandate clearing, but killers are meant to describe siblings at the same distance from the root; many engines clear them at the start of a search, and some clear ply + 2 before searching a node's children.
   - Why it matters: the first iterations of each search are ordered with killers from unrelated positions. They are only tried if legal, so it is harmless for correctness; a tiny ordering cost. Very small strength effect.
   - Confidence: high on the behaviour, low on its cost.
   - Fix: clear the killers in `reset_nodes` (start of a search), or shift them by two plies.

7. **History penalties are unbounded on the negative side, and the table is never aged between moves.**
   - Code: halving happens only when the rewarded entry exceeds 100,000 (`engine/src/search/alphabeta.rs:285-291`). Penalised entries are never checked, so a quiet move that often fails before a cutoff can drift towards `i32::MIN` over a long session (history persists across all `go` commands until `ucinewgame`). In a release build an overflow would wrap to a huge positive value and the move would be ordered above the TT move (`engine/src/search/ordering.rs:7`, `:56`); in a debug build it panics.
   - Source: the History page warns against saturation and describes clamping or gravity so values stay in `[-MAX, MAX]`.
   - Why it matters: reaching overflow needs millions of penalties on one entry, so it is unlikely but possible in a long `go infinite` analysis in the browser. Before overflow, very old penalties also dominate ordering ("history from 50 moves ago"), which costs some strength.
   - Confidence: high that the bound is missing; low that it overflows in real games.
   - Fix: apply the halving test to every updated entry (or clamp every entry), and halve or clear history at the start of each search. History gravity (step 3, upgrade 6) replaces this cleanly.

8. **Losing captures are ordered before killers and quiet moves; no SEE anywhere.**
   - Code: every capture scores `CAPTURE_BASE + MVV-LVA` (`engine/src/search/ordering.rs:37-45`), above killers (`:51-54`); quiescence searches every capture (`engine/src/search/qsearch.rs:51`).
   - Source: the Quiescence page recommends skipping captures with negative SEE; ordering pages place losing captures after killers.
   - Why it matters: strength loss from ordering and quiescence explosions (e.g. queen takes a defended pawn). Not a bug.
   - Confidence: high.
   - Fix: static exchange evaluation, already planned as step 3 upgrade 5. Listed here for completeness only.

9. **A fully searched root move from an aborted iteration is thrown away.**
   - Code: when an iteration aborts after earlier ones finished, `search` keeps the previous result even if the aborted iteration already proved a different root move better (`engine/src/search/mod.rs:384-389`; same in `engine/src/session.rs:166-173`). `root_best` is only used when no iteration finished.
   - Source: the Iterative Deepening page notes that partial results may be accepted, and that searching the previous best first makes this safe.
   - Why it matters: at short time controls a move that beat the previous best by a fail-high and full re-search is usually the better choice. Small strength loss, mostly at fast time controls. Correctness is fine as is: no score from the aborted iteration is used.
   - Confidence: medium.
   - Fix: record whether the root move was fully searched and beat alpha after the first move; if so, prefer it over the previous iteration's move. Only safe if the previous best is guaranteed to be searched first (see 10).

10. **The previous best root move relies on the TT slot to be searched first.**
    - Code: root ordering uses only the TT entry of the root position (`engine/src/search/alphabeta.rs:33`). That slot can be overwritten during the iteration by a different position that maps to the same index with a deeper draft (`engine/src/search/tt.rs:137`); the root entry is rewritten only at the end of the iteration (`alphabeta.rs:87-90`).
    - Source: iterative deepening depends on the previous PV move being tried first.
    - Why it matters: rare (one slot out of about a million at 16 MB), but when it happens the iteration is ordered badly and the PV can jump. Small; it also matters for fix 9.
    - Confidence: high on the mechanism, low on frequency.
    - Fix: keep the previous iteration's best move in `Searcher` and give it the TT score at the root explicitly.

11. **Null move: fifty-move counter and draws after a pass.**
    - Code: `make_null_move` increments the fifty-move counter (`engine/src/board/mod.rs:517`), so at counter 99 the null-move child returns an immediate draw (`engine/src/search/alphabeta.rs:126`); if beta is at or below 0 that draw "fails high" and prunes the node.
    - Source: the Null Move page does not discuss this; it is a corner case.
    - Why it matters: only at counter 99 with beta <= 0. Harmless in practice.
    - Confidence: high on the mechanism, negligible impact.
    - Fix: optional; skip null move when the counter is already at 99 or more.

12. **Transposition cutoffs ignore path-dependent draws (graph history interaction).**
    - Code: TT entries are stored and reused regardless of the repetition history or fifty-move counter on the path (`engine/src/search/alphabeta.rs:151-164`, `:267`).
    - Source: the TT page names this as a known, generally accepted weakness.
    - Why it matters: occasionally a draw score is reused where the position is not a draw, or the reverse. Harmless difference shared with almost every engine.
    - Confidence: high on the mechanism.
    - Fix: none needed now.

13. **En passant is hashed when a capture is pseudo-legal, not legal.**
    - Code: `ep_is_hashed` checks only that a pawn of the side to move attacks the square (`engine/src/board/mod.rs:307-314`); a pinned pawn still counts.
    - Source: the Zobrist page says to hash the file only when a legal capture exists.
    - Why it matters: two positions that are the same under the rules (the capture is illegal) can hash differently, so a repetition through such a position is missed. Very rare and harmless; it also matches the Polyglot book convention, which is useful for opening books. Incremental and from-scratch hashing agree (contract tested).
    - Confidence: high.
    - Fix: none recommended.

14. **No aspiration windows.** Expected; the root always searches `(-INF, INF)` (`engine/src/search/alphabeta.rs:42-43`). Step 3 upgrade 1.

15. **The search contract test does not pin repetition draws in search.**
    - Code: `detects_draws` only asserts `board.repetition_count() >= 2` (`engine/tests/contract/search.rs:181-188`); nothing checks that the search scores a repeated position as 0.
    - Why it matters: fix 2 changes repetition behaviour, and there is no test to show it still detects in-tree repetitions. Test gap, not a bug.
    - Fix: add a new (non-contract, or new contract) test where the only non-losing line is a repetition and the score must be 0, before changing anything in item 2. Existing contract tests are not to be weakened.

Checked and found correct, so not listed as differences: mate score store and probe adjustment, TT cutoffs only at non-PV nodes, PVS re-search conditions at root and interior, LMR re-search order, quiescence stand pat and in-check evasions, check extension placement, mate distance pruning bounds, abort handling (no aborted score, TT entry, killer or history update escapes), UCI `mate N` conversion, consecutive null moves, null move in check or with only pawns, repetition never crossing a null move or an irreversible move, incremental and from-scratch hash agreement, ply limit and stack depth.

## What to fix first

Ordered by expected impact. Each one is its own commit with a test first (AGENTS.md) and its own SPRT.

1. Keep the TT move at fail-low nodes (difference 1). `bug fix (gainer SPRT [0,10])`
2. Do not reduce killers in LMR (difference 4). `bug fix (gainer SPRT [0,10])`
3. Bound history on both sides and age it per search (difference 7), unless history gravity (step 3) lands first and replaces it. `refactor (non-regression SPRT [-10,0])`
4. Track the previous best root move explicitly and accept a fully searched better root move from an aborted iteration (differences 10 and 9, in that order). `bug fix (gainer SPRT [0,10])`
5. Repetition: twofold only inside the tree, threefold across the root (difference 2), after adding the missing search repetition test (difference 15). `bug fix (gainer SPRT [0,10])`
6. Clear killers at the start of each search (difference 6). `refactor (non-regression SPRT [-10,0])`
7. Mate takes precedence over the fifty-move rule (difference 3), and skip null move at counter 99 (difference 11). Correctness fixes too rare to show Elo. `refactor (non-regression SPRT [-10,0])`

Left to step 3 as planned upgrades rather than fixes: SEE ordering and quiescence pruning (8), PV-aware and log-based LMR (5), aspiration windows (14).

## Links

- Alpha-Beta: https://www.chessprogramming.org/Alpha-Beta
- Donald Knuth (Knuth and Moore 1975 reference): https://www.chessprogramming.org/Donald_Knuth
- Knuth and Moore open copy linked from the wiki (host did not resolve, not read): http://www-public.it-sudparis.eu/~gibson/Teaching/CSC4504/ReadingMaterial/KnuthMoore75.pdf
- NegaScout: https://www.chessprogramming.org/NegaScout
- Principal Variation Search: https://www.chessprogramming.org/Principal_Variation_Search
- Reinefeld open copy linked from the wiki (now an unrelated site, not read): http://www.top-5000.nl/ps/An%20improvement%20to%20the%20scout%20tree%20search%20algorithm.pdf
- Zobrist Hashing: https://www.chessprogramming.org/Zobrist_Hashing
- Zobrist 1970 report linked from the wiki (certificate error, not read): http://www.cs.wisc.edu/techreports/1970/TR88.pdf
- Transposition Table: https://www.chessprogramming.org/Transposition_Table
- Null Move Pruning: https://www.chessprogramming.org/Null_Move_Pruning
- Late Move Reductions: https://www.chessprogramming.org/Late_Move_Reductions
- Quiescence Search: https://www.chessprogramming.org/Quiescence_Search
- Killer Heuristic: https://www.chessprogramming.org/Killer_Heuristic
- History Heuristic: https://www.chessprogramming.org/History_Heuristic
- Check Extensions: https://www.chessprogramming.org/Check_Extensions
- Mate Distance Pruning: https://www.chessprogramming.org/Mate_Distance_Pruning
- Iterative Deepening: https://www.chessprogramming.org/Iterative_Deepening
- Repetitions: https://www.chessprogramming.org/Repetitions
