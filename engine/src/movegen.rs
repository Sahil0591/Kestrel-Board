//! Fully legal move generation.
//!
//! Legality comes from check and pin masks rather than make/test/unmake:
//! - the king never steps onto an attacked square (attacks computed with the king removed, so it
//!   cannot "hide" behind itself on a slider's ray),
//! - in double check only the king moves,
//! - in single check other pieces must capture the checker or block between it and the king,
//! - pinned pieces only move along the line through their king and the pinner,
//! - en passant is verified by recomputing attacks on the king with both pawns moved, which covers
//!   the case where the two pawns leaving the same rank expose the king to a rook or queen,
//! - castling requires no check and no attacked or occupied square on the king's path.

use crate::board::attacks::{between, line};
use crate::board::{
    bishop_attacks, king_attacks, knight_attacks, pawn_attacks, rook_attacks, Bitboard, Board,
    CastlingRights, Color, Move, PieceType, Square,
};

/// Maximum number of moves a [`MoveList`] holds (the most in any legal position is 218).
pub const MAX_MOVES: usize = 256;

/// A fixed-capacity, stack-allocated list of moves.
#[derive(Clone)]
pub struct MoveList {
    moves: [Move; MAX_MOVES],
    len: usize,
}

impl MoveList {
    /// An empty list.
    #[inline]
    pub fn new() -> MoveList {
        MoveList {
            moves: [Move::NULL; MAX_MOVES],
            len: 0,
        }
    }

    /// Appends a move.
    #[inline]
    pub fn push(&mut self, mv: Move) {
        debug_assert!(self.len < MAX_MOVES);
        self.moves[self.len] = mv;
        self.len += 1;
    }

    /// Removes every move.
    #[inline]
    pub fn clear(&mut self) {
        self.len = 0;
    }

    /// Number of moves.
    #[inline]
    pub fn len(&self) -> usize {
        self.len
    }

    /// True if the list is empty.
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// The moves as a slice.
    #[inline]
    pub fn as_slice(&self) -> &[Move] {
        &self.moves[..self.len]
    }

    /// The moves as a mutable slice (for in-place move ordering).
    #[inline]
    pub fn as_mut_slice(&mut self) -> &mut [Move] {
        &mut self.moves[..self.len]
    }

    /// Iterates over the moves.
    #[inline]
    pub fn iter(&self) -> std::slice::Iter<'_, Move> {
        self.as_slice().iter()
    }

    /// True if `mv` is in the list.
    #[inline]
    pub fn contains(&self, mv: Move) -> bool {
        self.as_slice().contains(&mv)
    }

    /// Swaps the moves at `a` and `b`.
    #[inline]
    pub fn swap(&mut self, a: usize, b: usize) {
        self.as_mut_slice().swap(a, b);
    }
}

impl Default for MoveList {
    fn default() -> MoveList {
        MoveList::new()
    }
}

impl std::ops::Index<usize> for MoveList {
    type Output = Move;
    #[inline]
    fn index(&self, i: usize) -> &Move {
        &self.as_slice()[i]
    }
}

impl<'a> IntoIterator for &'a MoveList {
    type Item = &'a Move;
    type IntoIter = std::slice::Iter<'a, Move>;
    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

impl std::fmt::Debug for MoveList {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_list()
            .entries(self.iter().map(|m| m.to_uci()))
            .finish()
    }
}

/// Clears `list` and fills it with every legal move in `board`.
pub fn generate_legal(board: &Board, list: &mut MoveList) {
    list.clear();
    generate::<false>(board, list);
}

/// Clears `list` and fills it with the legal "noisy" moves for quiescence search: every capture
/// (including en passant) plus promotions to a queen. Underpromotions are left out, both quiet and
/// capturing. Quiet check evasions are not included even when in check.
pub fn generate_noisy(board: &Board, list: &mut MoveList) {
    list.clear();
    generate::<true>(board, list);
}

/// Pieces of the side to move that are pinned to their own king.
fn pinned(board: &Board, us: Color, ksq: Square, occ: Bitboard) -> Bitboard {
    let them = !us;
    let queens = board.pieces_of(them, PieceType::Queen);
    let snipers = (rook_attacks(ksq, Bitboard::EMPTY)
        & (board.pieces_of(them, PieceType::Rook) | queens))
        | (bishop_attacks(ksq, Bitboard::EMPTY)
            & (board.pieces_of(them, PieceType::Bishop) | queens));
    let own = board.colors(us);
    let mut pinned = Bitboard::EMPTY;
    for s in snipers {
        let blockers = between(ksq, s) & occ;
        if !blockers.more_than_one() && (blockers & own).any() {
            pinned |= blockers;
        }
    }
    pinned
}

#[inline]
fn push_promotions<const NOISY: bool>(
    list: &mut MoveList,
    from: Square,
    to: Square,
    capture: bool,
) {
    list.push(Move::new_promotion(from, to, PieceType::Queen, capture));
    if !NOISY {
        list.push(Move::new_promotion(from, to, PieceType::Knight, capture));
        list.push(Move::new_promotion(from, to, PieceType::Rook, capture));
        list.push(Move::new_promotion(from, to, PieceType::Bishop, capture));
    }
}

#[inline]
fn push_targets(list: &mut MoveList, from: Square, targets: Bitboard, enemy: Bitboard) {
    for to in targets {
        let flag = if enemy.contains(to) {
            Move::CAPTURE
        } else {
            Move::QUIET
        };
        list.push(Move::new(from, to, flag));
    }
}

fn generate<const NOISY: bool>(board: &Board, list: &mut MoveList) {
    let us = board.side_to_move();
    let them = !us;
    let own = board.colors(us);
    let enemy = board.colors(them);
    let occ = own | enemy;
    let ksq = board.king_square(us);
    let checkers = board.attackers_to(ksq, occ) & enemy;
    let targets_base = if NOISY { enemy } else { !own };

    // King moves: test each destination with the king removed from the occupancy.
    let occ_no_king = occ.without(ksq);
    for to in king_attacks(ksq) & targets_base {
        if (board.attackers_to(to, occ_no_king) & enemy).is_empty() {
            let flag = if enemy.contains(to) {
                Move::CAPTURE
            } else {
                Move::QUIET
            };
            list.push(Move::new(ksq, to, flag));
        }
    }

    if checkers.more_than_one() {
        return;
    }

    // Squares that resolve a single check (capture the checker or block), or everything.
    let check_mask = match checkers.lsb() {
        Some(c) => between(ksq, c).with(c),
        None => Bitboard::ALL,
    };
    let pinned = pinned(board, us, ksq, occ);
    let piece_targets = targets_base & check_mask;

    for from in board.pieces_of(us, PieceType::Knight) & !pinned {
        push_targets(list, from, knight_attacks(from) & piece_targets, enemy);
    }
    let queens = board.pieces_of(us, PieceType::Queen);
    for from in board.pieces_of(us, PieceType::Bishop) | queens {
        let mut t = bishop_attacks(from, occ) & piece_targets;
        if pinned.contains(from) {
            t &= line(ksq, from);
        }
        push_targets(list, from, t, enemy);
    }
    for from in board.pieces_of(us, PieceType::Rook) | queens {
        let mut t = rook_attacks(from, occ) & piece_targets;
        if pinned.contains(from) {
            t &= line(ksq, from);
        }
        push_targets(list, from, t, enemy);
    }

    // Pawns.
    let (promo_rank, start_rank) = match us {
        Color::White => (7, 1),
        Color::Black => (0, 6),
    };
    let forward = |sq: Square| match us {
        Color::White => Square::from_index(sq.index() as u8 + 8),
        Color::Black => Square::from_index(sq.index() as u8 - 8),
    };
    for from in board.pieces_of(us, PieceType::Pawn) {
        let allowed = if pinned.contains(from) {
            line(ksq, from) & check_mask
        } else {
            check_mask
        };

        // Pushes (pawns never stand on the last rank, so `forward` stays on the board).
        let one = forward(from);
        if !occ.contains(one) {
            if one.rank() == promo_rank {
                if allowed.contains(one) {
                    push_promotions::<NOISY>(list, from, one, false);
                }
            } else if !NOISY {
                if allowed.contains(one) {
                    list.push(Move::new(from, one, Move::QUIET));
                }
                if from.rank() == start_rank {
                    let two = forward(one);
                    if !occ.contains(two) && allowed.contains(two) {
                        list.push(Move::new(from, two, Move::DOUBLE_PUSH));
                    }
                }
            }
        }

        // Captures.
        let attacks = pawn_attacks(us, from);
        for to in attacks & enemy & allowed {
            if to.rank() == promo_rank {
                push_promotions::<NOISY>(list, from, to, true);
            } else {
                list.push(Move::new(from, to, Move::CAPTURE));
            }
        }

        // En passant: verify by recomputing attacks on the king after the capture.
        if let Some(ep) = board.ep_square() {
            if attacks.contains(ep) {
                let cap_sq = Square::new(ep.file(), from.rank());
                let occ_after = occ.without(from).without(cap_sq).with(ep);
                let attackers = board.attackers_to(ksq, occ_after) & enemy.without(cap_sq);
                if attackers.is_empty() {
                    list.push(Move::new(from, ep, Move::EN_PASSANT));
                }
            }
        }
    }

    // Castling (standard chess only: king on e1/e8, rooks on the corners).
    if !NOISY && checkers.is_empty() {
        let rights = board.castling_rights();
        let back = if us == Color::White { 0 } else { 56 };
        let sq = |i: u8| Square::from_index(back + i);
        let safe = |s: Square| (board.attackers_to(s, occ) & enemy).is_empty();
        if rights.has(CastlingRights::king_side(us))
            && (occ & (Bitboard::from_square(sq(5)) | Bitboard::from_square(sq(6)))).is_empty()
            && safe(sq(5))
            && safe(sq(6))
        {
            list.push(Move::new(ksq, sq(6), Move::KING_CASTLE));
        }
        if rights.has(CastlingRights::queen_side(us))
            && (occ & (between(sq(0), sq(4)))).is_empty()
            && safe(sq(3))
            && safe(sq(2))
        {
            list.push(Move::new(ksq, sq(2), Move::QUEEN_CASTLE));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn legal_uci(fen: &str) -> Vec<String> {
        let b = Board::from_fen(fen).unwrap();
        let mut list = MoveList::new();
        generate_legal(&b, &mut list);
        list.iter().map(|m| m.to_uci()).collect()
    }

    #[test]
    fn en_passant_pin_along_rank() {
        let moves = legal_uci("8/8/8/KPp4r/8/8/8/7k w - c6 0 2");
        assert!(!moves.contains(&"b5c6".to_string()), "{moves:?}");
        assert!(moves.contains(&"b5b6".to_string()));
        // Without the rook the capture is fine.
        let moves = legal_uci("8/8/8/KPp5/8/8/8/7k w - c6 0 2");
        assert!(moves.contains(&"b5c6".to_string()));
    }

    #[test]
    fn en_passant_resolves_pawn_check() {
        // The d5 pawn gives check; capturing it en passant is legal.
        let moves = legal_uci("8/8/8/2Pp4/2K5/8/8/7k w - d6 0 2");
        assert!(moves.contains(&"c5d6".to_string()), "{moves:?}");
    }

    #[test]
    fn castling_through_check_is_rejected() {
        // The bishop on a6 covers f1.
        let moves = legal_uci("4k3/8/b7/8/8/8/8/4K2R w K - 0 1");
        assert!(!moves.contains(&"e1g1".to_string()));
        // The rook on c8 covers c1 (but b1 being attacked would not matter).
        let moves = legal_uci("2r1k3/8/8/8/8/8/8/R3K3 w Q - 0 1");
        assert!(!moves.contains(&"e1c1".to_string()));
        let moves = legal_uci("1r2k3/8/8/8/8/8/8/R3K3 w Q - 0 1");
        assert!(moves.contains(&"e1c1".to_string()));
        // No castling out of check.
        let moves = legal_uci("4k3/8/8/8/8/8/4r3/R3K2R w KQ - 0 1");
        assert!(!moves.iter().any(|m| m == "e1g1" || m == "e1c1"));
        // No castling through a piece.
        let moves = legal_uci("4k3/8/8/8/8/8/8/RN2K2R w KQ - 0 1");
        assert!(!moves.contains(&"e1c1".to_string()));
        assert!(moves.contains(&"e1g1".to_string()));
    }

    #[test]
    fn promotions_to_all_four_pieces() {
        let moves = legal_uci("3n3k/4P3/8/8/8/8/8/K7 w - - 0 1");
        for m in [
            "e7e8q", "e7e8r", "e7e8b", "e7e8n", "e7d8q", "e7d8r", "e7d8b", "e7d8n",
        ] {
            assert!(moves.contains(&m.to_string()), "missing {m}");
        }
    }

    #[test]
    fn noisy_moves_are_captures_and_queen_promotions() {
        let b = Board::from_fen("3n3k/4P3/8/8/8/2p5/1P6/K7 w - - 0 1").unwrap();
        let mut list = MoveList::new();
        generate_noisy(&b, &mut list);
        let mut got: Vec<String> = list.iter().map(|m| m.to_uci()).collect();
        got.sort();
        assert_eq!(got, vec!["b2c3", "e7d8q", "e7e8q"]);
        let mut all = MoveList::new();
        generate_legal(&b, &mut all);
        assert!(list.iter().all(|m| all.contains(*m)));
    }

    #[test]
    fn pinned_pieces_stay_on_the_line() {
        // The e2 rook is pinned by the e8 rook: it may only move along the e file.
        let moves = legal_uci("4r2k/8/8/8/8/8/4R3/4K3 w - - 0 1");
        let rook: Vec<&String> = moves.iter().filter(|m| m.starts_with("e2")).collect();
        assert_eq!(rook.len(), 6, "{rook:?}");
        assert!(rook.iter().all(|m| m.as_bytes()[2] == b'e'));
    }

    #[test]
    fn double_check_only_king_moves() {
        let b = Board::from_fen("4k3/8/8/8/8/5n2/8/R3K2r w - - 0 1").unwrap();
        assert_eq!(b.checkers().popcount(), 2);
        let mut list = MoveList::new();
        generate_legal(&b, &mut list);
        assert!(!list.is_empty());
        assert!(list.iter().all(|m| m.from() == Square::E1));
    }

    #[test]
    fn parse_uci_move_matches_legal_moves() {
        let b = Board::startpos();
        assert!(b.parse_uci_move("e2e4").unwrap().is_double_push());
        assert!(b.parse_uci_move("e2e5").is_none());
        assert!(b.parse_uci_move("e1g1").is_none());
        let b = Board::from_fen("4k3/8/8/8/8/8/8/4K2R w K - 0 1").unwrap();
        assert!(b.parse_uci_move("e1g1").unwrap().is_castle());
        let b = Board::from_fen("7k/4P3/8/8/8/8/8/K7 w - - 0 1").unwrap();
        assert_eq!(
            b.parse_uci_move("e7e8N").unwrap().promotion(),
            Some(PieceType::Knight)
        );
        assert!(b.parse_uci_move("e7e8").is_none());
    }
}
