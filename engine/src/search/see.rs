//! Static exchange evaluation (SEE): the material outcome of the exchange a move starts on its
//! target square, with both sides recapturing with their least valuable attacker and either
//! side free to stop when going on would lose. Pins, checks and overloaded defenders are
//! ignored. Sliders hidden behind a capturer (x-rays) join in, because the attackers are
//! recomputed with the capturer removed from the occupancy.
//!
//! Only the threshold form is needed: [`see_ge`] answers "does this move win at least
//! `threshold` centipawns?" and stops as soon as the answer is decided.

use crate::board::{Bitboard, Board, Move, PieceType, Square};

/// Piece values for SEE only (not the evaluation), indexed by [`PieceType::index`]: pawn,
/// knight, bishop, rook, queen, king. The king is worth more than any exchange, so a king that
/// captures onto a square the opponent still attacks always loses the exchange.
pub const SEE_VALUES: [i32; 6] = [100, 300, 300, 500, 900, 20_000];

/// SEE value of a piece type.
#[inline]
pub fn see_value(kind: PieceType) -> i32 {
    SEE_VALUES[kind.index()]
}

/// True if `mv` (legal in `board`) wins at least `threshold` centipawns by static exchange.
///
/// - Quiet moves capture nothing: their value is minus what the opponent can win by capturing
///   the moved piece on its new square.
/// - En passant captures a pawn that is not on the target square; that pawn leaves the
///   occupancy, so a slider behind it is seen.
/// - A promotion gains the promoted piece minus the pawn, and the promoted piece is what stands
///   on the square afterwards. Only the first move gets this: a pawn that recaptures on the
///   last rank later in the exchange counts as a pawn (conservative for that side).
/// - Castling captures nothing and moves the king to a square the opponent cannot attack, so
///   its value is 0.
pub fn see_ge(board: &Board, mv: Move, threshold: i32) -> bool {
    if mv.is_castle() {
        return threshold <= 0;
    }
    let from = mv.from();
    let to = mv.to();
    let us = board.side_to_move();
    let Some(moved) = board.moved_piece(mv) else {
        return threshold <= 0;
    };

    let captured = board.captured_piece(mv).map_or(0, see_value);
    let promo_gain = mv
        .promotion()
        .map_or(0, |p| see_value(p) - see_value(PieceType::Pawn));
    // Keeping what this move wins must already reach the threshold.
    let mut balance = captured + promo_gain - threshold;
    if balance < 0 {
        return false;
    }
    // Even losing the piece now on the square still reaches it.
    let on_square = mv.promotion().unwrap_or(moved);
    balance -= see_value(on_square);
    if balance >= 0 {
        return true;
    }

    let mut occ = board.occupancy().without(from).with(to);
    if mv.is_en_passant() {
        occ = occ.without(Square::new(to.file(), from.rank()));
    }
    let mut attackers = board.attackers_to(to, occ) & occ;
    // `balance` is the result for the side that made the last capture, assuming the side to
    // move now recaptures; the side to move now captures if that leaves it at 0 or better.
    let mut side = !us;
    loop {
        let mine = attackers & board.colors(side);
        if mine.is_empty() {
            break;
        }
        let (kind, sq) = least_valuable(board, mine);
        occ = occ.without(sq);
        attackers = board.attackers_to(to, occ) & occ;
        side = !side;
        // Negamax step: the capturer's result is the negated balance plus the piece it takes,
        // minus its own piece if it gets taken back. The `- 1` makes the test strict, so that
        // an exactly even outcome counts for the side that started (threshold reached).
        balance = -balance - 1 - see_value(kind);
        if balance >= 0 {
            // A king may only capture if the square is no longer attacked; otherwise the
            // capture is illegal and the side that wanted to make it is the one that lost.
            if kind == PieceType::King && (attackers & board.colors(side)).any() {
                side = !side;
            }
            break;
        }
    }
    // `side` is the side that ran out of profitable captures: the move reaches the threshold
    // if that is the opponent.
    side != us
}

/// The least valuable piece in `set` (not empty) and its square.
#[inline]
fn least_valuable(board: &Board, set: Bitboard) -> (PieceType, Square) {
    for i in 0..6 {
        let kind = PieceType::from_index(i);
        if let Some(sq) = (set & board.pieces(kind)).lsb() {
            return (kind, sq);
        }
    }
    unreachable!("least_valuable called with an empty set")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The position with colours swapped and the board mirrored top to bottom.
    fn mirror_fen(fen: &str) -> String {
        let fields: Vec<&str> = fen.split_whitespace().collect();
        let board: Vec<String> = fields[0]
            .split('/')
            .rev()
            .map(|rank| rank.chars().map(swap_case).collect())
            .collect();
        let side = if fields[1] == "w" { "b" } else { "w" };
        let castling = if fields[2] == "-" {
            "-".to_string()
        } else {
            let swapped: String = fields[2].chars().map(swap_case).collect();
            let mut upper: String = swapped.chars().filter(|c| c.is_uppercase()).collect();
            upper.extend(swapped.chars().filter(|c| c.is_lowercase()));
            upper
        };
        let ep = if fields[3] == "-" {
            "-".to_string()
        } else {
            mirror_square(fields[3])
        };
        format!(
            "{} {side} {castling} {ep} {} {}",
            board.join("/"),
            fields[4],
            fields[5]
        )
    }

    fn swap_case(c: char) -> char {
        if c.is_uppercase() {
            c.to_ascii_lowercase()
        } else {
            c.to_ascii_uppercase()
        }
    }

    fn mirror_square(sq: &str) -> String {
        let mut chars = sq.chars();
        let file = chars.next().unwrap();
        let rank = chars.next().unwrap().to_digit(10).unwrap();
        format!("{file}{}", 9 - rank)
    }

    fn mirror_move(uci: &str) -> String {
        format!(
            "{}{}{}",
            mirror_square(&uci[0..2]),
            mirror_square(&uci[2..4]),
            &uci[4..]
        )
    }

    /// Asserts that the SEE of `uci` in `fen` is exactly `value` (`see_ge` holds at `value`
    /// and fails at `value + 1`), and the same for the colour-flipped position.
    fn assert_see(fen: &str, uci: &str, value: i32) {
        for (fen, uci) in [
            (fen.to_string(), uci.to_string()),
            (mirror_fen(fen), mirror_move(uci)),
        ] {
            let board = Board::from_fen(&fen).unwrap();
            let mv = board
                .parse_uci_move(&uci)
                .unwrap_or_else(|| panic!("{uci} is not legal in {fen}"));
            assert!(see_ge(&board, mv, value), "{fen} {uci}: SEE below {value}");
            assert!(
                !see_ge(&board, mv, value + 1),
                "{fen} {uci}: SEE above {value}"
            );
        }
    }

    #[test]
    fn mirror_helpers_flip_colours() {
        assert_eq!(
            mirror_fen("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1"),
            "4k3/8/8/8/3Pp3/8/8/4K3 b - d3 0 1"
        );
        assert_eq!(mirror_move("e7d8q"), "e2d1q");
    }

    #[test]
    fn simple_captures() {
        // Pawn takes an undefended knight.
        assert_see("4k3/8/8/3n4/4P3/8/8/4K3 w - - 0 1", "e4d5", 300);
        // Rook takes a pawn, the c6 pawn takes the rook back.
        assert_see("4k3/8/2p5/3p4/8/8/8/3RK3 w - - 0 1", "d1d5", -400);
        // The e5 pawn has no defender.
        assert_see(
            "1k1r4/1pp4p/p7/4p3/8/P5P1/1PP4P/2K1R3 w - - 0 1",
            "e1e5",
            100,
        );
    }

    #[test]
    fn x_rays_join_the_exchange() {
        // NxP, NxN, RxN, BxR, QxB, QxQ: both queens stand behind a slider of their own side.
        assert_see(
            "1k1r3q/1ppn3p/p4b2/4p3/8/P2N2P1/1PP1R1BP/2K1Q3 w - - 0 1",
            "d3e5",
            -200,
        );
        // RxP, RxR, RxR: the d1 rook backs up the d2 rook.
        assert_see("4k3/3r4/8/3p4/8/8/3R4/3RK3 w - - 0 1", "d2d5", 100);
    }

    #[test]
    fn en_passant_captures_the_pawn_beside() {
        // Nothing defends d6.
        assert_see("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", "e5d6", 100);
        // The black king takes back on d6.
        assert_see("8/4k3/8/3pP3/8/8/8/4K3 w - d6 0 1", "e5d6", 0);
    }

    #[test]
    fn quiet_moves_and_castling() {
        // The knight steps onto a square the c4 pawn attacks.
        assert_see("4k3/8/8/8/2p5/8/8/2N1K3 w - - 0 1", "c1d3", -300);
        // A square nobody attacks.
        assert_see("4k3/8/8/8/2p5/8/8/2N1K3 w - - 0 1", "c1e2", 0);
        // Castling captures nothing.
        assert_see("4k3/8/8/8/8/8/8/4K2R w K - 0 1", "e1g1", 0);
    }

    #[test]
    fn king_captures() {
        // The king takes an undefended pawn (it is the pawn giving check).
        assert_see("4k3/8/8/8/8/8/3p4/4K3 w - - 0 1", "e1d2", 100);
        // RxP: the black king cannot take back, the d1 queen guards d7 through the rook.
        assert_see("4k3/3p4/8/8/8/8/3R4/3QK3 w - - 0 1", "d2d7", 100);
    }

    #[test]
    fn promotions_count_the_new_piece() {
        // PxR=Q, nothing takes back: 500 + 800.
        assert_see("3r3k/4P3/8/8/8/8/8/4K3 w - - 0 1", "e7d8q", 1300);
        // PxR=Q, KxQ: 500 + 800 - 900.
        assert_see("3rk3/4P3/8/8/8/8/8/4K3 w - - 0 1", "e7d8q", 400);
        // A push to an undefended square, as a queen and as a knight.
        assert_see("7k/4P3/8/8/8/8/8/4K3 w - - 0 1", "e7e8q", 800);
        assert_see("7k/4P3/8/8/8/8/8/4K3 w - - 0 1", "e7e8n", 200);
        // A push the a8 rook takes back: 800 - 900.
        assert_see("r6k/4P3/8/8/8/8/8/4K3 w - - 0 1", "e7e8q", -100);
    }
}
