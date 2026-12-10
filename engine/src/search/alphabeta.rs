//! Negamax alpha-beta with principal variation search, check extension, mate distance pruning,
//! reverse futility pruning, null-move pruning, futility pruning, late move pruning, static
//! exchange (SEE) pruning, singular extensions, late move reductions and draw detection
//! (repetition, fifty-move rule, insufficient material).

use std::sync::atomic::AtomicBool;

use super::ordering::{history_bonus, history_update, OrderedMoves};
use super::see::see_ge;
use super::tt::{Bound, Entry};
use super::{skill_offset, Frame, Searcher, INF, MATE, MATE_BOUND, MAX_PLY, NO_EVAL};
use crate::board::{Board, Move, PieceType};
use crate::movegen::{generate_legal, MoveList};

impl Searcher {
    /// Searches the root position to `depth` inside the window `(alpha, beta)` (fail-soft).
    /// Returns the best move and its score, or `None` if there are no legal moves. A score
    /// `<= alpha` is an upper bound (fail low: the move means nothing), a score `>= beta` a lower
    /// bound (fail high: the move loop stops there); only a score strictly inside the window is
    /// exact. On abort the returned values are meaningless (`self.aborted`).
    ///
    /// At skill levels with noise the caller passes the full window and every root move is
    /// searched with it, so each gets an exact score; the move with the best score plus its
    /// deterministic offset is chosen and its real score is returned.
    ///
    /// `lead` (when legal) is searched first, whatever the TT slot of the root holds: the
    /// previous iteration's best move, or the move that failed high in an earlier attempt at
    /// this depth. A later move that beats every move before it with a completed full-window
    /// re-search is recorded in `root_proven`, so an aborted iteration can still play it (see
    /// [`choose_after_abort`](super::choose_after_abort)). `root_first` and `root_proven` are
    /// kept across the aspiration re-searches of one iteration: `root_first` is the first move
    /// of the first attempt, and every proof stays a proof against it.
    pub(crate) fn search_root(
        &mut self,
        b: &mut Board,
        depth: i32,
        window: (i32, i32),
        lead: Option<Move>,
        stop: &AtomicBool,
    ) -> Option<(Move, i32)> {
        let mut list = MoveList::new();
        generate_legal(b, &mut list);
        if list.is_empty() {
            return None;
        }
        self.pv_len[0] = 0;
        self.root_depth = depth;
        // The root has no static eval: `improving` at ply 2 never compares against it.
        self.stack[0] = Frame::EMPTY;
        let noise = self.skill_noise();
        let hash = b.hash();
        let tt_move = match lead {
            Some(mv) if list.iter().any(|&m| m == mv) => mv,
            _ => self.tt.probe(hash, 0).map_or(Move::NULL, |e| e.mv),
        };
        let side = b.side_to_move().index();
        let mut ordered = OrderedMoves::new(
            b,
            &list,
            tt_move,
            Some(&self.killers[0]),
            Some(&self.history[side]),
        );
        let (alpha0, beta) = window;
        let mut alpha = alpha0;
        let mut best_move = Move::NULL;
        let mut best_score = -INF;
        let mut best_noisy = i32::MIN;

        while let Some(mv) = ordered.next(&mut list) {
            let first = ordered.count() == 1;
            if first && self.root_first.is_none() {
                self.root_first = Some(mv);
            }
            self.make(b, mv);
            let score = if noise > 0 || first {
                -self.negamax(b, depth - 1, 1, -beta, -alpha, stop, true)
            } else {
                let s = -self.negamax(b, depth - 1, 1, -alpha - 1, -alpha, stop, true);
                if s > alpha && !self.aborted {
                    -self.negamax(b, depth - 1, 1, -beta, -alpha, stop, true)
                } else {
                    s
                }
            };
            self.unmake(b);
            if self.aborted {
                break;
            }
            let noisy = if noise > 0 && score.abs() < MATE_BOUND {
                score + skill_offset(hash, self.skill, mv, noise)
            } else {
                score
            };
            let improves = if noise > 0 {
                noisy > best_noisy
            } else {
                score > best_score
            };
            if improves {
                best_noisy = noisy;
                best_score = score;
                best_move = mv;
                // Below the window the score is only an upper bound: no fallback move.
                if score > alpha0 {
                    self.root_best = Some((mv, score));
                }
                self.update_pv(0, mv);
                // A later move that beat alpha: its null-window score was above alpha, so the
                // re-search ran and finished (no abort), and its score (exact, or a lower bound
                // when it fails high) is above everything searched before it, the first move
                // included.
                if noise == 0 && !first && score > alpha {
                    self.root_proven = Some((mv, score));
                }
                if noise == 0 && score > alpha {
                    alpha = score;
                }
                if score >= beta {
                    break;
                }
            }
        }
        // Only an exact score goes to the TT; a failed aspiration attempt stores nothing.
        if !self.aborted && !best_move.is_null() && best_score > alpha0 && best_score < beta {
            self.tt
                .store(hash, best_move, best_score, depth, Bound::Exact, 0);
        }
        Some((best_move, best_score))
    }

    /// Copies the child's principal variation behind `mv` at `ply`.
    pub(crate) fn update_pv(&mut self, ply: usize, mv: Move) {
        let child_len = if ply + 1 < MAX_PLY {
            self.pv_len[ply + 1].max(ply + 1)
        } else {
            ply + 1
        };
        self.pv_table[ply][ply] = mv;
        for i in ply + 1..child_len {
            self.pv_table[ply][i] = self.pv_table[ply + 1][i];
        }
        self.pv_len[ply] = child_len;
    }

    /// Negamax alpha-beta. Returns the score from the side to move's point of view.
    ///
    /// When `stack[ply].excluded` holds a move, this call is the singular extension
    /// verification search of the node at `ply`: that move is skipped, and the TT cutoff, the
    /// TT store, reverse futility pruning, null move and a nested singular test are left out.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn negamax(
        &mut self,
        b: &mut Board,
        mut depth: i32,
        ply: usize,
        mut alpha: i32,
        mut beta: i32,
        stop: &AtomicBool,
        allow_null: bool,
    ) -> i32 {
        self.pv_len[ply] = ply;
        let excluded = self.stack[ply].excluded;
        let excluding = !excluded.is_null();
        if self.should_stop(stop) {
            return 0;
        }

        // Draws.
        if b.halfmove_clock() >= 100 || b.is_repetition() || b.has_insufficient_material() {
            return 0;
        }
        // Mate distance pruning.
        alpha = alpha.max(-MATE + ply as i32);
        beta = beta.min(MATE - ply as i32 - 1);
        if alpha >= beta {
            return alpha;
        }

        let in_check = b.in_check();
        // A verification search gets its depth from a node whose depth already holds the check
        // extension: it is not added twice.
        if in_check && !excluding {
            depth += 1;
        }
        if depth <= 0 {
            return self.qsearch(b, ply, alpha, beta, stop);
        }
        if ply >= MAX_PLY - 1 {
            return self.static_eval(b);
        }
        self.nodes += 1;
        self.seldepth = self.seldepth.max(ply);

        let pv_node = beta - alpha > 1;
        let hash = b.hash();
        let entry = self.tt.probe(hash, ply);
        // In a verification search the TT entry describes the node with every move, the
        // excluded TT move included: neither its move nor its bound applies here.
        let tt_move = if excluding {
            Move::NULL
        } else {
            entry.map_or(Move::NULL, |e| e.mv)
        };
        if let (Some(e), false) = (entry, excluding) {
            if !pv_node && e.depth >= depth {
                let cut = match e.bound {
                    Bound::Exact => true,
                    Bound::Lower => e.score >= beta,
                    Bound::Upper => e.score <= alpha,
                };
                if cut {
                    return e.score;
                }
            }
        }

        // Static eval, once per node (none in check), and the per-ply stack entry. It is written
        // before any child is searched, so no stale value from another branch is read below.
        let static_eval = if in_check {
            NO_EVAL
        } else {
            self.static_eval(b)
        };
        // `excluded` is kept: the verification search writes the same frame as its node.
        self.stack[ply] = Frame {
            static_eval,
            excluded,
        };
        let improving = improving(&self.stack, ply);

        // Reverse futility pruning: near the horizon, a static eval far above beta is trusted.
        if !excluding
            && rfp_allowed(pv_node, in_check, depth, beta, static_eval)
            && static_eval - rfp_margin(depth, improving) >= beta
        {
            return static_eval;
        }

        // Null-move pruning: if passing still fails high, the position is good enough.
        if allow_null
            && !excluding
            && !pv_node
            && !in_check
            && depth >= 3
            && beta.abs() < MATE_BOUND
        {
            let us = b.side_to_move();
            let non_pawn = b.colors(us) & !(b.pieces(PieceType::Pawn) | b.pieces(PieceType::King));
            if non_pawn.any() && static_eval >= beta {
                let r = 2 + depth / 6;
                self.make_null(b);
                let score = -self.negamax(b, depth - 1 - r, ply + 1, -beta, -beta + 1, stop, false);
                self.unmake_null(b);
                if self.aborted {
                    return 0;
                }
                if score >= beta {
                    return if score >= MATE_BOUND { beta } else { score };
                }
            }
        }

        let mut list = MoveList::new();
        generate_legal(b, &mut list);
        if list.is_empty() {
            return if in_check { -MATE + ply as i32 } else { 0 };
        }

        // Singular extensions: when the TT move scored well enough, search every other move at
        // about half the depth against a window below that score. If none reaches it, the TT
        // move is singular and is searched one ply deeper.
        let mut singular_move = Move::NULL;
        if singular_candidate(ply, depth, self.root_depth, excluding, entry.as_ref())
            && list.contains(tt_move)
        {
            let tt_score = entry.map_or(0, |e| e.score);
            let s_beta = tt_score - SE_MARGIN * depth;
            let s_depth = (depth - 1) / 2;
            self.stack[ply].excluded = tt_move;
            let score = self.negamax(b, s_depth, ply, s_beta - 1, s_beta, stop, false);
            self.stack[ply].excluded = Move::NULL;
            if self.aborted {
                return 0;
            }
            // The verification search wrote this ply's PV; the move loop rebuilds it.
            self.pv_len[ply] = ply;
            if score < s_beta {
                singular_move = tt_move;
                #[cfg(test)]
                {
                    self.singular_extensions += 1;
                }
            }
        }

        let side = b.side_to_move().index();
        let killers = self.killers[ply];
        let mut ordered =
            OrderedMoves::new(b, &list, tt_move, Some(&killers), Some(&self.history[side]));
        let original_alpha = alpha;
        let mut best = -INF;
        let mut best_move = Move::NULL;
        let mut quiets_tried: [Move; 64] = [Move::NULL; 64];
        let mut quiet_count = 0;
        // Futility pruning: the node-level conditions once, the margin test per move below.
        let futility_value = if fp_allowed(pv_node, in_check, depth, alpha, beta, static_eval) {
            Some(static_eval + fp_margin(depth, improving))
        } else {
            None
        };
        // Late move pruning: after `lmp_limit` quiet moves have been searched, the remaining
        // quiet moves are skipped (`skip_quiets`). The picker hands out the winning captures and
        // queen promotions before the quiets and the losing captures and underpromotions after
        // them, so the loop keeps going and only the prunable quiets are passed over.
        let lmp_limit = if lmp_allowed(pv_node, in_check, depth, alpha, beta) {
            Some(lmp_limit(depth, improving))
        } else {
            None
        };
        let mut quiets_searched = 0;
        let mut skip_quiets = false;
        // SEE pruning: the node-level conditions once, the exchange test per move below.
        let see_allowed = see_prune_allowed(pv_node, in_check, depth, alpha, beta);
        // Futility, late move and SEE pruning stay on in a verification search: a skipped move
        // only raises `best` to at most alpha (`s_beta - 1`), so it never makes a move look
        // as good as the TT move, which is what the search asks.
        let mut excluded_seen = false;

        while let Some(mv) = ordered.next(&mut list) {
            if mv == excluded {
                excluded_seen = true;
                continue;
            }
            // Index among the moves this node searches (the excluded move does not count).
            let index = ordered.count() - 1 - usize::from(excluded_seen);
            let quiet = !mv.is_capture() && !mv.is_promotion();
            let killer = killers.contains(&mv);
            // The exchange test needs the position before the move; whether the move gives check
            // is only known after it. A quiet move already skipped by late move pruning (unless
            // it gives check, and then SEE pruning keeps it too) needs no exchange test, nor does
            // a capture the picker found to win material, since it passes every threshold <= 0.
            let see_losing = see_allowed
                && see_move_candidate(index, mv.is_promotion(), killer, mv == tt_move)
                && !(quiet && skip_quiets)
                && (quiet || ordered.last_is_bad_capture())
                && !see_ge(b, mv, see_threshold(depth, quiet));
            self.make(b, mv);
            let gives_check = b.in_check();
            if see_losing && !gives_check {
                self.unmake(b);
                // Same bookkeeping as late move pruning: the skipped move is assumed not to beat
                // alpha, so `best` is raised to alpha; it is not a searched move.
                best = best.max(alpha);
                continue;
            }
            if skip_quiets && lmp_move_prunable(quiet, gives_check, killer, mv == tt_move) {
                self.unmake(b);
                // As with futility pruning, the skipped move is assumed not to beat alpha, so
                // `best` is raised to alpha (the node is non-PV: alpha is still the original
                // null-window alpha here, since any score above it is a cutoff). A fail-low
                // result is then alpha, an upper bound that also covers the unsearched moves,
                // never the possibly lower or mated score of the moves searched. It is not a
                // searched move: no `best_move`, no PV and no history penalty.
                best = best.max(alpha);
                continue;
            }
            if let Some(fv) = futility_value {
                if fv <= alpha && fp_move_prunable(index, quiet, gives_check) {
                    self.unmake(b);
                    // The skipped move is assumed to score at most `fv` (<= alpha), so `best` is
                    // raised to it: a fail-low result then stays an honest upper bound for the
                    // skipped moves too, instead of the possibly much lower score of the moves
                    // that were searched. It is not a searched move: no `best_move`, no PV and
                    // no entry in `quiets_tried` (no history penalty).
                    best = best.max(fv);
                    continue;
                }
            }
            let new_depth = depth - 1 + i32::from(mv == singular_move);
            let score = if index == 0 {
                -self.negamax(b, new_depth, ply + 1, -beta, -alpha, stop, true)
            } else {
                let reduction =
                    lmr_reduction(depth, index, quiet && !in_check && !gives_check, killer);
                let mut s = -self.negamax(
                    b,
                    new_depth - reduction,
                    ply + 1,
                    -alpha - 1,
                    -alpha,
                    stop,
                    true,
                );
                if s > alpha && reduction > 0 && !self.aborted {
                    s = -self.negamax(b, new_depth, ply + 1, -alpha - 1, -alpha, stop, true);
                }
                if s > alpha && s < beta && !self.aborted {
                    s = -self.negamax(b, new_depth, ply + 1, -beta, -alpha, stop, true);
                }
                s
            };
            self.unmake(b);
            if self.aborted {
                return 0;
            }

            if score > best {
                best = score;
                best_move = mv;
                if score > alpha {
                    alpha = score;
                    self.update_pv(ply, mv);
                    if score >= beta {
                        if quiet {
                            self.reward_quiet(side, ply, mv, depth, &quiets_tried[..quiet_count]);
                        }
                        break;
                    }
                }
            }
            if quiet && quiet_count < quiets_tried.len() {
                quiets_tried[quiet_count] = mv;
                quiet_count += 1;
            }
            if quiet {
                quiets_searched += 1;
                if lmp_limit.is_some_and(|limit| quiets_searched >= limit) {
                    skip_quiets = true;
                }
            }
        }

        // A verification search stores nothing. Its score is a bound for the node without its
        // TT move, so storing it under the node's key would overwrite the real entry (the one
        // the singular test just read) with a bound that is wrong for the full node. A key
        // adjusted by the excluded move would keep it apart, but such an entry only helps a
        // later verification search of the same node at the same depth, which is rare at
        // depth 8 and up; skipping the store is the simplest safe choice.
        if excluding {
            return best;
        }
        let bound = if best >= beta {
            Bound::Lower
        } else if best > original_alpha {
            Bound::Exact
        } else {
            Bound::Upper
        };
        // At a fail-low node no move is really best: store none, so the table keeps the move
        // from an earlier visit of this position.
        let tt_store_move = if bound == Bound::Upper {
            Move::NULL
        } else {
            best_move
        };
        self.tt.store(hash, tt_store_move, best, depth, bound, ply);
        best
    }

    /// Killer and history update after a quiet move caused a beta cutoff; quiet moves tried
    /// before it are penalised. History uses gravity, so every entry stays within
    /// `[-HISTORY_MAX, HISTORY_MAX]` without halving.
    fn reward_quiet(&mut self, side: usize, ply: usize, mv: Move, depth: i32, failed: &[Move]) {
        let k = &mut self.killers[ply];
        if k[0] != mv {
            k[1] = k[0];
            k[0] = mv;
        }
        let bonus = history_bonus(depth);
        let h = &mut self.history[side];
        history_update(&mut h[mv.from().index()][mv.to().index()], bonus);
        for m in failed {
            history_update(&mut h[m.from().index()][m.to().index()], -bonus);
        }
    }
}

/// Shallowest remaining depth at which singular extensions are tried.
const SE_DEPTH: i32 = 8;
/// The TT entry must come from a search at least `depth - SE_TT_DEPTH_MARGIN` deep.
const SE_TT_DEPTH_MARGIN: i32 = 3;
/// The verification window lies `SE_MARGIN * depth` cp below the TT score.
const SE_MARGIN: i32 = 2;

/// Whether the node at `ply` with remaining `depth` may test its TT move for singularity: not
/// at the root, not inside a verification search (`excluding`), from depth [`SE_DEPTH`], with
/// a TT move whose entry is a lower bound or exact, searched at least
/// `depth - SE_TT_DEPTH_MARGIN` deep and not a mate score, and only at plies below twice the
/// root depth, so that stacked extensions cannot run away. (Whether the TT move is legal here
/// is checked by the caller.)
fn singular_candidate(
    ply: usize,
    depth: i32,
    root_depth: i32,
    excluding: bool,
    entry: Option<&Entry>,
) -> bool {
    let Some(e) = entry else {
        return false;
    };
    ply > 0
        && !excluding
        && depth >= SE_DEPTH
        && (ply as i32) < 2 * root_depth
        && !e.mv.is_null()
        && e.depth >= depth - SE_TT_DEPTH_MARGIN
        && matches!(e.bound, Bound::Lower | Bound::Exact)
        && e.score.abs() < MATE_BOUND
}

/// Deepest remaining depth at which reverse futility pruning is tried.
const RFP_MAX_DEPTH: i32 = 6;
/// Reverse futility margin per ply of remaining depth, in cp.
const RFP_MARGIN_PER_PLY: i32 = 80;

/// Reverse futility margin: grows with depth, one ply less when the position is improving.
fn rfp_margin(depth: i32, improving: bool) -> i32 {
    RFP_MARGIN_PER_PLY * (depth - improving as i32)
}

/// Whether reverse futility pruning may be tried at a node (the margin test comes after): not
/// at PV nodes, not in check, only near the horizon, and never against a mate bound or with a
/// mate-like static eval. A singular extension's verification search skips it (checked by the
/// caller).
fn rfp_allowed(pv_node: bool, in_check: bool, depth: i32, beta: i32, static_eval: i32) -> bool {
    !pv_node
        && !in_check
        && depth <= RFP_MAX_DEPTH
        && beta.abs() < MATE_BOUND
        && static_eval != NO_EVAL
        && static_eval.abs() < MATE_BOUND
}

/// Deepest remaining depth at which futility pruning is tried.
const FP_MAX_DEPTH: i32 = 5;
/// Futility margin at depth 0, in cp.
const FP_MARGIN_BASE: i32 = 90;
/// Futility margin per ply of remaining depth, in cp.
const FP_MARGIN_PER_PLY: i32 = 90;

/// Futility margin: grows with depth, one ply more when the position is improving (an improving
/// eval is trusted less to stay below alpha).
fn fp_margin(depth: i32, improving: bool) -> i32 {
    FP_MARGIN_BASE + FP_MARGIN_PER_PLY * (depth + improving as i32)
}

/// Whether futility pruning may be tried at a node (the per-move test and the margin test come
/// after): not at PV nodes, not in check, only near the horizon, and never against a mate bound
/// or with a mate-like static eval.
fn fp_allowed(
    pv_node: bool,
    in_check: bool,
    depth: i32,
    alpha: i32,
    beta: i32,
    static_eval: i32,
) -> bool {
    !pv_node
        && !in_check
        && depth <= FP_MAX_DEPTH
        && alpha.abs() < MATE_BOUND
        && beta.abs() < MATE_BOUND
        && static_eval != NO_EVAL
        && static_eval.abs() < MATE_BOUND
}

/// Whether a move may be skipped by futility pruning: never the first move (so every node
/// searches at least one move), never a capture or promotion, never a move that gives check.
fn fp_move_prunable(index: usize, quiet: bool, gives_check: bool) -> bool {
    index > 0 && quiet && !gives_check
}

/// Deepest remaining depth at which late move pruning is tried.
const LMP_MAX_DEPTH: i32 = 6;
/// Base of the late move pruning limit, in quiet moves.
const LMP_BASE: i32 = 4;

/// Number of quiet moves searched at a node before late move pruning skips the remaining quiet
/// moves: `4 + depth^2` when improving, half of that when not.
fn lmp_limit(depth: i32, improving: bool) -> usize {
    let limit = LMP_BASE + depth * depth;
    (if improving { limit } else { limit / 2 }) as usize
}

/// Whether late move pruning may be tried at a node: not at PV nodes, not in check, only near
/// the horizon, and never against a mate bound.
fn lmp_allowed(pv_node: bool, in_check: bool, depth: i32, alpha: i32, beta: i32) -> bool {
    !pv_node
        && !in_check
        && depth <= LMP_MAX_DEPTH
        && alpha.abs() < MATE_BOUND
        && beta.abs() < MATE_BOUND
}

/// Whether a move may be skipped once the late move pruning limit is reached: only a quiet move
/// (no capture, no promotion) that gives no check and is neither a killer nor the TT move.
fn lmp_move_prunable(quiet: bool, gives_check: bool, killer: bool, tt_move: bool) -> bool {
    quiet && !gives_check && !killer && !tt_move
}

/// Deepest remaining depth at which SEE pruning is tried.
const SEE_MAX_DEPTH: i32 = 6;
/// A capture is skipped when it loses more than this much material per ply of depth, in cp.
const SEE_CAPTURE_MARGIN: i32 = 90;
/// A quiet move is skipped when it loses more than this times depth squared, in cp.
const SEE_QUIET_MARGIN: i32 = 20;

/// The SEE threshold a move must reach not to be skipped: `-90 * depth` for captures,
/// `-20 * depth^2` for quiet moves.
fn see_threshold(depth: i32, quiet: bool) -> i32 {
    if quiet {
        -SEE_QUIET_MARGIN * depth * depth
    } else {
        -SEE_CAPTURE_MARGIN * depth
    }
}

/// Whether SEE pruning may be tried at a node: not at PV nodes, not in check, only near the
/// horizon, and never against a mate bound.
fn see_prune_allowed(pv_node: bool, in_check: bool, depth: i32, alpha: i32, beta: i32) -> bool {
    !pv_node
        && !in_check
        && depth <= SEE_MAX_DEPTH
        && alpha.abs() < MATE_BOUND
        && beta.abs() < MATE_BOUND
}

/// Whether a move may be skipped by SEE pruning, before the exchange test (and the check test,
/// which comes after the move is made): never the first move, a promotion, a killer or the TT
/// move.
fn see_move_candidate(index: usize, promotion: bool, killer: bool, tt_move: bool) -> bool {
    index > 0 && !promotion && !killer && !tt_move
}

/// Whether the static eval at `ply` is higher than at `ply - 2` (the same side's previous
/// node). When `ply - 2` was in check, `ply - 4` is used; with no eval to compare, `false`.
fn improving(stack: &[Frame], ply: usize) -> bool {
    let eval = stack[ply].static_eval;
    if eval == NO_EVAL {
        return false;
    }
    let earlier = [2, 4]
        .into_iter()
        .filter(|&back| ply >= back)
        .map(|back| stack[ply - back].static_eval)
        .find(|&e| e != NO_EVAL);
    earlier.is_some_and(|e| eval > e)
}

/// Late move reduction for the move at `index` in the ordered list. Only quiet moves played
/// out of and without giving check (`reducible`) are reduced, and never a killer move: killers
/// are the quiet moves most likely to cause a cutoff.
fn lmr_reduction(depth: i32, index: usize, reducible: bool, killer: bool) -> i32 {
    if depth >= 3 && index >= 3 && reducible && !killer {
        if index >= 8 {
            2
        } else {
            1
        }
    } else {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::board::Square;

    #[test]
    fn reward_quiet_raises_the_cutoff_move_and_lowers_the_tried_ones() {
        use super::super::ordering::HISTORY_MAX;
        let board = Board::startpos();
        let cut = board.parse_uci_move("g1f3").unwrap();
        let tried = board.parse_uci_move("a2a3").unwrap();
        let mut s = Searcher::new(1);
        for _ in 0..1_000 {
            s.reward_quiet(0, 0, cut, 30, &[tried]);
        }
        let h = |s: &Searcher, m: Move| s.history[0][m.from().index()][m.to().index()];
        assert!(h(&s, cut) > 0 && h(&s, cut) <= HISTORY_MAX);
        assert!(h(&s, tried) < 0 && h(&s, tried) >= -HISTORY_MAX);
        assert_eq!(s.killers[0][0], cut);
        // The other side's table is untouched.
        assert!(s.history[1].iter().flatten().all(|&v| v == 0));
    }

    #[test]
    fn lmr_never_reduces_killer_moves() {
        // A late quiet move is reduced, a killer at the same index is not.
        assert_eq!(lmr_reduction(6, 4, true, false), 1);
        assert_eq!(lmr_reduction(6, 4, true, true), 0);
        assert_eq!(lmr_reduction(6, 10, true, false), 2);
        assert_eq!(lmr_reduction(6, 10, true, true), 0);
        // The other conditions are unchanged.
        assert_eq!(lmr_reduction(2, 10, true, false), 0);
        assert_eq!(lmr_reduction(6, 2, true, false), 0);
        assert_eq!(lmr_reduction(6, 10, false, false), 0);
    }

    #[test]
    fn rfp_margin_grows_with_depth_and_shrinks_when_improving() {
        assert_eq!(rfp_margin(1, false), 80);
        assert_eq!(rfp_margin(1, true), 0);
        assert_eq!(rfp_margin(3, false), 240);
        assert_eq!(rfp_margin(3, true), 160);
        assert_eq!(rfp_margin(6, false), 480);
    }

    #[test]
    fn rfp_is_never_tried_at_pv_check_deep_or_mate_nodes() {
        assert!(rfp_allowed(false, false, 1, 0, 500));
        assert!(rfp_allowed(false, false, RFP_MAX_DEPTH, -300, 500));
        assert!(!rfp_allowed(true, false, 3, 0, 500));
        assert!(!rfp_allowed(false, true, 3, 0, NO_EVAL));
        assert!(!rfp_allowed(false, true, 3, 0, 500));
        assert!(!rfp_allowed(false, false, RFP_MAX_DEPTH + 1, 0, 500));
        assert!(!rfp_allowed(false, false, 3, MATE_BOUND, 500));
        assert!(!rfp_allowed(false, false, 3, -MATE_BOUND, 500));
        assert!(!rfp_allowed(false, false, 3, MATE - 5, 500));
        assert!(!rfp_allowed(false, false, 3, 0, NO_EVAL));
        assert!(!rfp_allowed(false, false, 3, 0, MATE_BOUND));
    }

    #[test]
    fn fp_margin_grows_with_depth_and_when_improving() {
        assert_eq!(fp_margin(1, false), 180);
        assert_eq!(fp_margin(1, true), 270);
        assert_eq!(fp_margin(2, false), 270);
        assert_eq!(fp_margin(5, false), 540);
        assert_eq!(fp_margin(5, true), 630);
    }

    #[test]
    fn fp_is_never_tried_at_pv_check_deep_or_mate_nodes() {
        assert!(fp_allowed(false, false, 1, -1, 0, -500));
        assert!(fp_allowed(false, false, FP_MAX_DEPTH, 299, 300, -500));
        assert!(!fp_allowed(true, false, 3, -1, 1, -500));
        assert!(!fp_allowed(false, true, 3, -1, 0, NO_EVAL));
        assert!(!fp_allowed(false, true, 3, -1, 0, -500));
        assert!(!fp_allowed(false, false, FP_MAX_DEPTH + 1, -1, 0, -500));
        let m = MATE_BOUND;
        assert!(!fp_allowed(false, false, 3, m, m + 1, -500));
        assert!(!fp_allowed(false, false, 3, -m - 1, -m, -500));
        assert!(!fp_allowed(false, false, 3, MATE - 6, MATE - 5, -500));
        assert!(!fp_allowed(false, false, 3, -1, 0, NO_EVAL));
        assert!(!fp_allowed(false, false, 3, -1, 0, -MATE_BOUND));
    }

    #[test]
    fn fp_never_prunes_the_first_move_captures_promotions_or_checks() {
        assert!(fp_move_prunable(1, true, false));
        assert!(fp_move_prunable(20, true, false));
        assert!(!fp_move_prunable(0, true, false));
        // `quiet` is false for captures and promotions.
        assert!(!fp_move_prunable(5, false, false));
        assert!(!fp_move_prunable(5, true, true));
    }

    #[test]
    fn fp_prunes_quiets_and_keeps_a_valid_upper_bound() {
        // Black is a queen down; a null window far above the static eval at depth 1. Quiet
        // moves after the first are skipped, so fewer nodes than without pruning are searched,
        // and the fail-low score stays at or below alpha.
        let fen = "3qk3/8/8/8/8/8/8/QQ3K2 b - - 0 1";
        assert!(!Board::from_fen(fen).unwrap().in_check());
        let (_, _, eval) = probe(fen, 1, 0, 1);
        let alpha = eval + fp_margin(1, false) + 50;
        let (score, nodes, _) = probe(fen, 1, alpha, alpha + 1);
        assert!(score <= alpha);
        // The same depth with a PV window (no futility pruning) searches more nodes.
        let (_, pv_nodes, _) = probe(fen, 1, alpha - 1, alpha + 1);
        assert!(nodes < pv_nodes, "{nodes} vs {pv_nodes}");
    }

    #[test]
    fn lmp_limit_is_quadratic_and_halved_when_not_improving() {
        assert_eq!(lmp_limit(1, true), 5);
        assert_eq!(lmp_limit(1, false), 2);
        assert_eq!(lmp_limit(3, true), 13);
        assert_eq!(lmp_limit(3, false), 6);
        assert_eq!(lmp_limit(6, true), 40);
        assert_eq!(lmp_limit(6, false), 20);
    }

    #[test]
    fn lmp_is_never_tried_at_pv_check_deep_or_mate_nodes() {
        assert!(lmp_allowed(false, false, 1, -1, 0));
        assert!(lmp_allowed(false, false, LMP_MAX_DEPTH, 299, 300));
        assert!(!lmp_allowed(true, false, 3, -1, 1));
        assert!(!lmp_allowed(false, true, 3, -1, 0));
        assert!(!lmp_allowed(false, false, LMP_MAX_DEPTH + 1, -1, 0));
        let m = MATE_BOUND;
        assert!(!lmp_allowed(false, false, 3, m, m + 1));
        assert!(!lmp_allowed(false, false, 3, -m - 1, -m));
        assert!(!lmp_allowed(false, false, 3, MATE - 6, MATE - 5));
        assert!(!lmp_allowed(false, false, 3, -MATE + 5, -MATE + 6));
    }

    #[test]
    fn lmp_never_prunes_killers_the_tt_move_captures_promotions_or_checks() {
        assert!(lmp_move_prunable(true, false, false, false));
        // `quiet` is false for captures and promotions.
        assert!(!lmp_move_prunable(false, false, false, false));
        assert!(!lmp_move_prunable(true, true, false, false));
        assert!(!lmp_move_prunable(true, false, true, false));
        assert!(!lmp_move_prunable(true, false, false, true));
    }

    #[test]
    fn lmp_skips_late_quiets_and_keeps_a_valid_upper_bound() {
        // Only quiet moves (no captures, few checks). A null window just above the static eval
        // at depth 1: futility pruning does not apply (its margin is larger), so without late
        // move pruning every legal move would reach the quiescence search and count a node.
        let fen = "7k/8/8/8/8/8/8/1N2KB2 w - - 0 1";
        let b = Board::from_fen(fen).unwrap();
        let mut list = MoveList::new();
        generate_legal(&b, &mut list);
        let (_, _, eval) = probe(fen, 1, 0, 1);
        let alpha = eval + 100;
        assert!(eval + fp_margin(1, false) > alpha);
        let (score, nodes, _) = probe(fen, 1, alpha, alpha + 1);
        assert!(score <= alpha);
        assert!(
            (nodes as usize) < 1 + list.len(),
            "{nodes} nodes for {} moves",
            list.len()
        );
        // A PV window (no late move pruning) searches every move.
        let (_, pv_nodes, _) = probe(fen, 1, alpha - 1, alpha + 1);
        assert!((pv_nodes as usize) > list.len(), "{pv_nodes}");
    }

    #[test]
    fn see_thresholds_are_linear_for_captures_and_quadratic_for_quiets() {
        assert_eq!(see_threshold(1, false), -90);
        assert_eq!(see_threshold(4, false), -360);
        assert_eq!(see_threshold(1, true), -20);
        assert_eq!(see_threshold(3, true), -180);
        assert_eq!(see_threshold(SEE_MAX_DEPTH, true), -720);
    }

    #[test]
    fn see_pruning_is_never_tried_at_pv_check_deep_or_mate_nodes() {
        assert!(see_prune_allowed(false, false, 1, -1, 0));
        assert!(see_prune_allowed(false, false, SEE_MAX_DEPTH, 299, 300));
        assert!(!see_prune_allowed(true, false, 3, -1, 1));
        assert!(!see_prune_allowed(false, true, 3, -1, 0));
        assert!(!see_prune_allowed(false, false, SEE_MAX_DEPTH + 1, -1, 0));
        let m = MATE_BOUND;
        assert!(!see_prune_allowed(false, false, 3, m, m + 1));
        assert!(!see_prune_allowed(false, false, 3, -m - 1, -m));
    }

    #[test]
    fn see_pruning_spares_the_first_move_promotions_killers_and_the_tt_move() {
        assert!(see_move_candidate(1, false, false, false));
        assert!(!see_move_candidate(0, false, false, false));
        assert!(!see_move_candidate(3, true, false, false));
        assert!(!see_move_candidate(3, false, true, false));
        assert!(!see_move_candidate(3, false, false, true));
    }

    fn stack_of(evals: &[i32]) -> Vec<Frame> {
        evals
            .iter()
            .map(|&static_eval| Frame {
                static_eval,
                excluded: Move::NULL,
            })
            .collect()
    }

    #[test]
    fn improving_compares_with_two_or_four_plies_up() {
        // Two plies up is known: higher is improving, equal or lower is not.
        assert!(improving(&stack_of(&[NO_EVAL, 0, 10, 0, 20]), 4));
        assert!(!improving(&stack_of(&[NO_EVAL, 0, 20, 0, 20]), 4));
        assert!(!improving(&stack_of(&[NO_EVAL, 0, 30, 0, 20]), 4));
        // Two plies up was in check: four plies up is used.
        assert!(improving(&stack_of(&[10, 0, NO_EVAL, 0, 20]), 4));
        assert!(!improving(&stack_of(&[30, 0, NO_EVAL, 0, 20]), 4));
        // Nothing to compare with, or in check now: not improving.
        assert!(!improving(&stack_of(&[NO_EVAL, 0, NO_EVAL, 0, 20]), 4));
        assert!(!improving(&stack_of(&[NO_EVAL, 0, 20]), 2));
        assert!(!improving(&stack_of(&[NO_EVAL, 50]), 1));
        assert!(!improving(&stack_of(&[NO_EVAL, 0, 10, 0, NO_EVAL]), 4));
    }

    /// Runs `negamax` at ply 1 on a fresh searcher; returns the score and the node count.
    fn probe(fen: &str, depth: i32, alpha: i32, beta: i32) -> (i32, u64, i32) {
        // The hand-crafted evaluation: these tests pick positions and windows by its scores.
        let mut searcher = Searcher::with_evaluator(1, Box::new(crate::eval::Hce));
        let mut b = Board::from_fen(fen).unwrap();
        let eval = searcher.evaluate(&b);
        let stop = AtomicBool::new(false);
        let score = searcher.negamax(&mut b, depth, 1, alpha, beta, &stop, true);
        (score, searcher.nodes, eval)
    }

    #[test]
    fn rfp_returns_the_static_eval_without_searching_children() {
        // White is a queen up: far above a null window at 0.
        let fen = "4k3/8/8/8/8/8/8/3QK3 w - - 0 1";
        let (score, nodes, eval) = probe(fen, 2, -1, 0);
        assert_eq!(nodes, 1);
        assert_eq!(score, eval);
        // A PV window or a mate bound: searched.
        assert!(probe(fen, 2, -1, 1).1 > 1);
        assert!(probe(fen, 2, -MATE + 10, -MATE + 11).1 > 1);
        // Too deep for RFP (null move then searches children).
        assert!(probe(fen, RFP_MAX_DEPTH + 1, -1, 0).1 > 1);
        // In check (the black rook gives check): searched.
        assert!(probe("4k3/8/8/8/8/8/8/3QK2r w - - 0 1", 2, -1000, -999).1 > 1);
    }

    #[test]
    fn fail_low_store_keeps_the_tt_move() {
        let mut searcher = Searcher::new(1);
        let mut b = Board::startpos();
        let hash = b.hash();
        // A marker move that no search of this position can choose (e2 is occupied).
        let marker = Move::new(Square::E1, Square::E2, Move::QUIET);
        searcher.tt.store(hash, marker, 0, 0, Bound::Lower, 0);
        let stop = AtomicBool::new(false);
        // Every move fails low against a window far above any real score.
        let alpha = 5_000;
        let score = searcher.negamax(&mut b, 2, 1, alpha, alpha + 1, &stop, false);
        assert!(score <= alpha);
        let e = searcher.tt.probe(hash, 1).unwrap();
        assert_eq!(e.bound, Bound::Upper);
        assert_eq!(e.depth, 2);
        assert_eq!(
            e.mv, marker,
            "an upper-bound store must not replace the TT move"
        );
    }

    fn se_entry(mv: Move, score: i32, depth: i32, bound: Bound) -> Entry {
        Entry {
            mv,
            score,
            depth,
            bound,
        }
    }

    #[test]
    fn singular_candidate_needs_depth_a_good_tt_entry_and_a_normal_node() {
        let mv = Move::new(Square::E2, Square::E4, Move::QUIET);
        let e = se_entry(mv, 50, SE_DEPTH, Bound::Lower);
        let ok = singular_candidate;
        assert!(ok(3, SE_DEPTH, 10, false, Some(&e)));
        let exact = se_entry(mv, 50, SE_DEPTH, Bound::Exact);
        assert!(ok(3, SE_DEPTH, 10, false, Some(&exact)));
        // Depth.
        assert!(!ok(3, SE_DEPTH - 1, 10, false, Some(&e)));
        // The root never tests.
        assert!(!ok(0, SE_DEPTH, 10, false, Some(&e)));
        // No entry, or an entry without a move.
        assert!(!ok(3, SE_DEPTH, 10, false, None));
        let no_move = se_entry(Move::NULL, 50, SE_DEPTH, Bound::Lower);
        assert!(!ok(3, SE_DEPTH, 10, false, Some(&no_move)));
        // TT depth: at least depth - 3.
        let d = SE_DEPTH + 4;
        let shallow_ok = se_entry(mv, 50, d - SE_TT_DEPTH_MARGIN, Bound::Lower);
        let shallow = se_entry(mv, 50, d - SE_TT_DEPTH_MARGIN - 1, Bound::Lower);
        assert!(ok(3, d, 10, false, Some(&shallow_ok)));
        assert!(!ok(3, d, 10, false, Some(&shallow)));
        // An upper bound says nothing about how good the TT move is.
        let upper = se_entry(mv, 50, SE_DEPTH, Bound::Upper);
        assert!(!ok(3, SE_DEPTH, 10, false, Some(&upper)));
        // Mate scores either way.
        for score in [MATE_BOUND, -MATE_BOUND, MATE - 7, -MATE + 7] {
            let mate = se_entry(mv, score, SE_DEPTH, Bound::Lower);
            assert!(!ok(3, SE_DEPTH, 10, false, Some(&mate)));
        }
        // Already a verification search.
        assert!(!ok(3, SE_DEPTH, 10, true, Some(&e)));
        // Ply guard: below twice the root depth only.
        assert!(ok(19, SE_DEPTH, 10, false, Some(&e)));
        assert!(!ok(20, SE_DEPTH, 10, false, Some(&e)));
        assert!(!ok(3, SE_DEPTH, 0, false, Some(&e)));
    }

    /// White to move can take a hanging queen with the rook (Rxd5); every other move is far
    /// worse.
    const HANGING_QUEEN: &str = "4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1";

    #[test]
    fn verification_search_skips_the_excluded_move_and_stores_nothing() {
        let mut b = Board::from_fen(HANGING_QUEEN).unwrap();
        let take = b.parse_uci_move("d1d5").unwrap();
        let hash = b.hash();
        let stop = AtomicBool::new(false);
        // A normal search picks the capture.
        let mut s = Searcher::new(1);
        s.negamax(&mut b, 4, 1, -INF, INF, &stop, true);
        assert_eq!(s.pv_table[1][1], take);
        // A verification search with the capture excluded, a wide window so the PV is written.
        let mut s = Searcher::new(1);
        s.tt.store(hash, take, 900, 4, Bound::Lower, 1);
        let before = s.tt.probe(hash, 1).unwrap();
        s.stack[1].excluded = take;
        let score = s.negamax(&mut b, 4, 1, -INF, INF, &stop, true);
        assert!(
            score < 500,
            "without the capture white is not a queen up: {score}"
        );
        assert!(s.pv_len[1] > 1);
        assert_ne!(s.pv_table[1][1], take);
        assert_eq!(
            s.stack[1].excluded, take,
            "the frame keeps the excluded move"
        );
        // The node's entry is untouched.
        let entry = |s: &Searcher| {
            let e = s.tt.probe(hash, 1).unwrap();
            (e.mv, e.score, e.depth, e.bound)
        };
        let before = (before.mv, before.score, before.depth, before.bound);
        assert_eq!(entry(&s), before);
        // The same with a null window (no PV, but pruning and cutoffs are tried).
        let score = s.negamax(&mut b, 4, 1, -1, 0, &stop, true);
        assert!(score < 900);
        assert_eq!(entry(&s), before);
    }

    #[test]
    fn singular_test_runs_extends_and_clears_the_excluded_move() {
        // Deep enough for the singular test, with a TT entry for the capture: it is the only
        // good move, so the verification search fails low and the capture is extended.
        let mut b = Board::from_fen(HANGING_QUEEN).unwrap();
        let take = b.parse_uci_move("d1d5").unwrap();
        let hash = b.hash();
        let stop = AtomicBool::new(false);
        let run = |root_depth: i32, b: &mut Board| {
            let mut s = Searcher::new(1);
            s.root_depth = root_depth;
            s.tt.store(hash, take, 900, SE_DEPTH, Bound::Lower, 1);
            s.negamax(b, SE_DEPTH, 1, -INF, INF, &stop, true);
            s
        };
        // Root depth 0: the ply guard stops the singular test.
        let plain = run(0, &mut b);
        let s = run(SE_DEPTH, &mut b);
        assert_eq!(s.pv_table[1][1], take);
        assert_eq!(plain.pv_table[1][1], take);
        assert!(s.stack[1].excluded.is_null());
        // The capture is extended only where the singular test may run. (Node counts are no
        // guide: the extension changes move ordering below, which can save as many nodes.)
        assert_eq!(plain.singular_extensions, 0);
        assert!(s.singular_extensions > 0);
    }
}
