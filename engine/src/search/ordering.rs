//! Move ordering: TT move first, then winning and equal captures (static exchange evaluation
//! at least 0) by MVV-LVA (most valuable victim, least valuable attacker) and queen promotions,
//! then the two killer moves, then quiet moves by history score, then losing captures (SEE
//! below 0) by MVV-LVA, then underpromotions.

use super::see::see_ge;
use crate::board::{Board, Move, PieceType};
use crate::movegen::{MoveList, MAX_MOVES};

const TT_SCORE: i32 = 2_000_000;
const CAPTURE_BASE: i32 = 1_000_000;
const PROMO_SCORE: i32 = 950_000;
const KILLER_1: i32 = 900_000;
const KILLER_2: i32 = 899_000;
/// Base score of a losing capture: below every quiet move, above underpromotions.
const BAD_CAPTURE_BASE: i32 = -500_000;
/// Lowest score a quiet move gets, so its history never sinks below the losing captures.
const QUIET_FLOOR: i32 = BAD_CAPTURE_BASE + 1_000;
const UNDERPROMOTION: i32 = -1_000_000;

/// MVV-LVA score of a capture: victims dominate, the cheapest attacker breaks ties.
pub fn mvv_lva(victim: PieceType, attacker: PieceType) -> i32 {
    victim.index() as i32 * 10 + (5 - attacker.index() as i32)
}

/// Moves with their ordering scores; [`OrderedMoves::next`] hands them out best first.
pub struct OrderedMoves {
    scores: [i32; MAX_MOVES],
    next: usize,
}

impl OrderedMoves {
    /// Scores every move in `list`. `killers` and `history` may be `None` (quiescence search).
    pub fn new(
        board: &Board,
        list: &MoveList,
        tt_move: Move,
        killers: Option<&[Move; 2]>,
        history: Option<&[[i32; 64]; 64]>,
    ) -> OrderedMoves {
        let mut scores = [0; MAX_MOVES];
        for (i, &mv) in list.iter().enumerate() {
            scores[i] = if mv == tt_move && !mv.is_null() {
                TT_SCORE
            } else if mv.is_capture() {
                let victim = board.captured_piece(mv).unwrap_or(PieceType::Pawn);
                let attacker = board.moved_piece(mv).unwrap_or(PieceType::Pawn);
                let promo = if mv.promotion() == Some(PieceType::Queen) {
                    100
                } else {
                    0
                };
                // Capture-promotions keep the good-capture score (no SEE): the promotion
                // itself is worth more than nearly any recapture costs.
                if mv.is_promotion() || see_ge(board, mv, 0) {
                    CAPTURE_BASE + mvv_lva(victim, attacker) + promo
                } else {
                    BAD_CAPTURE_BASE + mvv_lva(victim, attacker)
                }
            } else if mv.promotion() == Some(PieceType::Queen) {
                PROMO_SCORE
            } else if mv.is_promotion() {
                // Underpromotions last.
                UNDERPROMOTION
            } else if killers.is_some_and(|k| k[0] == mv) {
                KILLER_1
            } else if killers.is_some_and(|k| k[1] == mv) {
                KILLER_2
            } else {
                history
                    .map_or(0, |h| h[mv.from().index()][mv.to().index()])
                    .max(QUIET_FLOOR)
            };
        }
        OrderedMoves { scores, next: 0 }
    }

    /// Moves the best remaining move of `list` to the front of the unsorted part and returns it
    /// (selection sort, so later moves are only sorted if the search gets that far).
    pub fn next(&mut self, list: &mut MoveList) -> Option<Move> {
        let n = list.len();
        if self.next >= n {
            return None;
        }
        let mut best = self.next;
        for i in self.next + 1..n {
            if self.scores[i] > self.scores[best] {
                best = i;
            }
        }
        list.swap(self.next, best);
        self.scores.swap(self.next, best);
        let mv = list[self.next];
        self.next += 1;
        Some(mv)
    }

    /// True if the move [`OrderedMoves::next`] handed out last is a losing capture (static
    /// exchange evaluation below 0). Capture-promotions never are.
    pub fn last_is_bad_capture(&self) -> bool {
        self.next > 0 && (BAD_CAPTURE_BASE..QUIET_FLOOR).contains(&self.scores[self.next - 1])
    }

    /// How many moves were handed out so far.
    pub fn count(&self) -> usize {
        self.next
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::movegen::generate_legal;

    #[test]
    fn mvv_lva_prefers_big_victims_and_small_attackers() {
        assert!(
            mvv_lva(PieceType::Queen, PieceType::Pawn) > mvv_lva(PieceType::Queen, PieceType::Rook)
        );
        assert!(
            mvv_lva(PieceType::Rook, PieceType::Queen)
                > mvv_lva(PieceType::Knight, PieceType::Pawn)
        );
    }

    #[test]
    fn tt_move_then_captures_in_mvv_lva_order() {
        // White can capture a queen with the pawn or the rook, a knight with the bishop.
        let board = Board::from_fen("4k3/8/8/2n5/1B1q4/4P3/8/3RK3 w - - 0 1").unwrap();
        let mut list = MoveList::new();
        generate_legal(&board, &mut list);
        let tt_move = board.parse_uci_move("e1f1").unwrap();
        let mut ordered = OrderedMoves::new(&board, &list, tt_move, None, None);
        let first: Vec<String> = (0..4)
            .map(|_| ordered.next(&mut list).unwrap().to_uci())
            .collect();
        assert_eq!(first, ["e1f1", "e3d4", "d1d4", "b4c5"]);
    }

    #[test]
    fn losing_captures_come_after_killers_and_quiets() {
        // Rxd5 loses the rook to the c6 pawn (SEE -400); Kf1 and Kd2 are the killers.
        let board = Board::from_fen("4k3/8/2p5/3p4/8/8/8/3RK3 w - - 0 1").unwrap();
        let mut list = MoveList::new();
        generate_legal(&board, &mut list);
        let killers = [
            board.parse_uci_move("e1f1").unwrap(),
            board.parse_uci_move("e1d2").unwrap(),
        ];
        let history = [[0; 64]; 64];
        let mut ordered =
            OrderedMoves::new(&board, &list, Move::NULL, Some(&killers), Some(&history));
        let mut order = Vec::new();
        let mut bad = Vec::new();
        while let Some(mv) = ordered.next(&mut list) {
            order.push(mv.to_uci());
            bad.push(ordered.last_is_bad_capture());
        }
        assert_eq!(order[..2], ["e1f1", "e1d2"]);
        assert_eq!(order.last().unwrap(), "d1d5");
        assert_eq!(bad.iter().filter(|&&b| b).count(), 1);
        assert!(bad.last().unwrap());
    }

    #[test]
    fn winning_captures_stay_before_killers() {
        // Rxd5 wins a pawn (the d5 pawn is undefended).
        let board = Board::from_fen("4k3/8/8/3p4/8/8/8/3RK3 w - - 0 1").unwrap();
        let mut list = MoveList::new();
        generate_legal(&board, &mut list);
        let killers = [board.parse_uci_move("e1f1").unwrap(), Move::NULL];
        let mut ordered = OrderedMoves::new(&board, &list, Move::NULL, Some(&killers), None);
        assert_eq!(ordered.next(&mut list).unwrap().to_uci(), "d1d5");
        assert!(!ordered.last_is_bad_capture());
        assert_eq!(ordered.next(&mut list).unwrap().to_uci(), "e1f1");
    }
}
