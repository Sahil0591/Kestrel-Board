//! Negamax alpha-beta with principal variation search, check extension, mate distance pruning,
//! null-move pruning, late move reductions and draw detection (repetition, fifty-move rule,
//! insufficient material).

use std::sync::atomic::AtomicBool;

use super::ordering::OrderedMoves;
use super::tt::Bound;
use super::{skill_offset, Searcher, INF, MATE, MATE_BOUND, MAX_PLY};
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
            b.make_move(mv);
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
            b.unmake_move();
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
        if in_check {
            depth += 1;
        }
        if depth <= 0 {
            return self.qsearch(b, ply, alpha, beta, stop);
        }
        if ply >= MAX_PLY - 1 {
            return self.evaluate(b);
        }
        self.nodes += 1;
        self.seldepth = self.seldepth.max(ply);

        let pv_node = beta - alpha > 1;
        let hash = b.hash();
        let entry = self.tt.probe(hash, ply);
        let tt_move = entry.map_or(Move::NULL, |e| e.mv);
        if let Some(e) = entry {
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

        // Null-move pruning: if passing still fails high, the position is good enough.
        if allow_null && !pv_node && !in_check && depth >= 3 && beta.abs() < MATE_BOUND {
            let us = b.side_to_move();
            let non_pawn = b.colors(us) & !(b.pieces(PieceType::Pawn) | b.pieces(PieceType::King));
            if non_pawn.any() && self.evaluate(b) >= beta {
                let r = 2 + depth / 6;
                b.make_null_move();
                let score = -self.negamax(b, depth - 1 - r, ply + 1, -beta, -beta + 1, stop, false);
                b.unmake_null_move();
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

        let side = b.side_to_move().index();
        let killers = self.killers[ply];
        let mut ordered =
            OrderedMoves::new(b, &list, tt_move, Some(&killers), Some(&self.history[side]));
        let original_alpha = alpha;
        let mut best = -INF;
        let mut best_move = Move::NULL;
        let mut quiets_tried: [Move; 64] = [Move::NULL; 64];
        let mut quiet_count = 0;

        while let Some(mv) = ordered.next(&mut list) {
            let index = ordered.count() - 1;
            let quiet = !mv.is_capture() && !mv.is_promotion();
            b.make_move(mv);
            let gives_check = b.in_check();
            let new_depth = depth - 1;
            let score = if index == 0 {
                -self.negamax(b, new_depth, ply + 1, -beta, -alpha, stop, true)
            } else {
                let reduction = lmr_reduction(
                    depth,
                    index,
                    quiet && !in_check && !gives_check,
                    killers.contains(&mv),
                );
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
            b.unmake_move();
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
    /// before it are penalised.
    fn reward_quiet(&mut self, side: usize, ply: usize, mv: Move, depth: i32, failed: &[Move]) {
        let k = &mut self.killers[ply];
        if k[0] != mv {
            k[1] = k[0];
            k[0] = mv;
        }
        let bonus = (depth * depth).min(400);
        let h = &mut self.history[side];
        h[mv.from().index()][mv.to().index()] += bonus;
        for m in failed {
            h[m.from().index()][m.to().index()] -= bonus;
        }
        if h[mv.from().index()][mv.to().index()].abs() > 100_000 {
            for row in h.iter_mut() {
                for v in row.iter_mut() {
                    *v /= 2;
                }
            }
        }
    }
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
}
