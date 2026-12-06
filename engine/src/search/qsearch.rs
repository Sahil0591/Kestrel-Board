//! Quiescence search: at the horizon, keep searching captures and queen promotions until the
//! position is quiet, so the evaluation is never taken in the middle of an exchange. Captures
//! that lose material by static exchange evaluation are skipped. In check, every legal evasion
//! is searched (there is no stand-pat), so mates at the horizon are seen.

use std::sync::atomic::AtomicBool;

use super::ordering::OrderedMoves;
use super::{Searcher, INF, MATE, MAX_PLY};
use crate::board::{Board, Move};
use crate::movegen::{generate_legal, generate_noisy, MoveList};

impl Searcher {
    /// Quiescence search. Returns the score from the side to move's point of view.
    pub(crate) fn qsearch(
        &mut self,
        b: &mut Board,
        ply: usize,
        mut alpha: i32,
        beta: i32,
        stop: &AtomicBool,
    ) -> i32 {
        self.pv_len[ply] = ply;
        if self.should_stop(stop) {
            return 0;
        }
        self.nodes += 1;
        self.seldepth = self.seldepth.max(ply);
        if b.has_insufficient_material() {
            return 0;
        }
        if ply >= MAX_PLY - 1 {
            return self.static_eval(b);
        }

        let in_check = b.in_check();
        let mut list = MoveList::new();
        let mut best;
        if in_check {
            generate_legal(b, &mut list);
            if list.is_empty() {
                return -MATE + ply as i32;
            }
            best = -INF;
        } else {
            let stand_pat = self.static_eval(b);
            if stand_pat >= beta {
                return stand_pat;
            }
            alpha = alpha.max(stand_pat);
            best = stand_pat;
            generate_noisy(b, &mut list);
        }

        let mut ordered = OrderedMoves::new(b, &list, Move::NULL, None, None);
        while let Some(mv) = ordered.next(&mut list) {
            // A losing capture (SEE below 0, judged by the move ordering) is not searched: the
            // stand-pat score is already a better bound for it. Not in check, where every
            // evasion counts.
            if !in_check && ordered.last_is_bad_capture() {
                continue;
            }
            self.make(b, mv);
            let score = -self.qsearch(b, ply + 1, -beta, -alpha, stop);
            self.unmake(b);
            if self.aborted {
                return 0;
            }
            if score > best {
                best = score;
                if score > alpha {
                    alpha = score;
                    self.update_pv(ply, mv);
                    if score >= beta {
                        break;
                    }
                }
            }
        }
        best
    }
}
