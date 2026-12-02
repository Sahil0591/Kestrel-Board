//! `Move`: a chess move packed into 16 bits.

use super::types::{PieceType, Square};
use std::fmt;

/// A move packed into a `u16`: bits 0-5 from square, bits 6-11 to square, bits 12-15 flags.
///
/// Flag values (the usual "from-to-flags" layout):
///
/// | Flag | Meaning |
/// |---|---|
/// | 0 | quiet move |
/// | 1 | double pawn push |
/// | 2 | king side castle |
/// | 3 | queen side castle |
/// | 4 | capture |
/// | 5 | en passant capture |
/// | 8-11 | promotion to knight, bishop, rook, queen |
/// | 12-15 | capture with promotion to knight, bishop, rook, queen |
///
/// Castling is encoded as the king move (`e1g1`, `e1c1`, ...).
#[derive(Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct Move(u16);

impl Move {
    /// The null move (`0000` in UCI). Never legal, safe as a "no move" marker.
    pub const NULL: Move = Move(0);

    /// Quiet move flag.
    pub const QUIET: u16 = 0;
    /// Double pawn push flag.
    pub const DOUBLE_PUSH: u16 = 1;
    /// King side castle flag.
    pub const KING_CASTLE: u16 = 2;
    /// Queen side castle flag.
    pub const QUEEN_CASTLE: u16 = 3;
    /// Capture flag.
    pub const CAPTURE: u16 = 4;
    /// En passant capture flag.
    pub const EN_PASSANT: u16 = 5;
    /// Promotion bit (add 0..4 for knight, bishop, rook, queen).
    pub const PROMOTION: u16 = 8;
    /// Promotion with capture (add 0..4 for knight, bishop, rook, queen).
    pub const PROMOTION_CAPTURE: u16 = 12;

    /// Builds a move from its parts. `flags` is one of the flag constants above.
    #[inline]
    pub const fn new(from: Square, to: Square, flags: u16) -> Move {
        Move(from.index() as u16 | (to.index() as u16) << 6 | flags << 12)
    }

    /// Builds a promotion move; `capture` selects the capturing variant.
    #[inline]
    pub const fn new_promotion(from: Square, to: Square, piece: PieceType, capture: bool) -> Move {
        let base = if capture {
            Self::PROMOTION_CAPTURE
        } else {
            Self::PROMOTION
        };
        Move::new(from, to, base + piece.index() as u16 - 1)
    }

    /// Raw 16-bit encoding (useful for compact transposition table entries).
    #[inline]
    pub const fn raw(self) -> u16 {
        self.0
    }

    /// Rebuilds a move from [`Move::raw`].
    #[inline]
    pub const fn from_raw(raw: u16) -> Move {
        Move(raw)
    }

    /// Origin square.
    #[inline]
    pub const fn from(self) -> Square {
        Square::from_index((self.0 & 63) as u8)
    }

    /// Destination square (for castling: the king's destination).
    #[inline]
    pub const fn to(self) -> Square {
        Square::from_index((self.0 >> 6 & 63) as u8)
    }

    /// Flag nibble (see the table on [`Move`]).
    #[inline]
    pub const fn flags(self) -> u16 {
        self.0 >> 12
    }

    /// True for [`Move::NULL`].
    #[inline]
    pub const fn is_null(self) -> bool {
        self.0 == 0
    }

    /// True for any capture, including en passant and capturing promotions.
    #[inline]
    pub const fn is_capture(self) -> bool {
        self.flags() & Self::CAPTURE != 0
    }

    /// True for en passant captures.
    #[inline]
    pub const fn is_en_passant(self) -> bool {
        self.flags() == Self::EN_PASSANT
    }

    /// True for both castling moves.
    #[inline]
    pub const fn is_castle(self) -> bool {
        self.flags() == Self::KING_CASTLE || self.flags() == Self::QUEEN_CASTLE
    }

    /// True for double pawn pushes.
    #[inline]
    pub const fn is_double_push(self) -> bool {
        self.flags() == Self::DOUBLE_PUSH
    }

    /// True for promotions (capturing or not).
    #[inline]
    pub const fn is_promotion(self) -> bool {
        self.flags() & Self::PROMOTION != 0
    }

    /// The promotion piece, if this is a promotion.
    #[inline]
    pub const fn promotion(self) -> Option<PieceType> {
        if self.is_promotion() {
            Some(PieceType::from_index((self.flags() & 3) as usize + 1))
        } else {
            None
        }
    }

    /// True for moves that are neither captures nor promotions.
    #[inline]
    pub const fn is_quiet(self) -> bool {
        self.flags() & (Self::CAPTURE | Self::PROMOTION) == 0
    }

    /// UCI long algebraic notation: `e2e4`, `e7e8q`, `e1g1` for castling, `0000` for the null move.
    pub fn to_uci(self) -> String {
        self.to_string()
    }
}

impl fmt::Display for Move {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.is_null() {
            return write!(f, "0000");
        }
        write!(f, "{}{}", self.from(), self.to())?;
        if let Some(p) = self.promotion() {
            write!(f, "{}", p.char())?;
        }
        Ok(())
    }
}

impl fmt::Debug for Move {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Move({self}, flags {})", self.flags())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encoding_round_trips() {
        let m = Move::new(Square::E2, Square::E4, Move::DOUBLE_PUSH);
        assert_eq!(m.from(), Square::E2);
        assert_eq!(m.to(), Square::E4);
        assert!(m.is_double_push());
        assert!(!m.is_capture());
        assert_eq!(m.to_uci(), "e2e4");
        assert_eq!(Move::from_raw(m.raw()), m);
    }

    #[test]
    fn promotions_to_all_four_pieces() {
        for (p, s) in [
            (PieceType::Knight, "e7e8n"),
            (PieceType::Bishop, "e7e8b"),
            (PieceType::Rook, "e7e8r"),
            (PieceType::Queen, "e7e8q"),
        ] {
            let quiet = Move::new_promotion(Square::E7, Square::E8, p, false);
            assert_eq!(quiet.promotion(), Some(p));
            assert!(!quiet.is_capture());
            assert_eq!(quiet.to_uci(), s);
            let cap = Move::new_promotion(Square::E7, Square::E8, p, true);
            assert_eq!(cap.promotion(), Some(p));
            assert!(cap.is_capture());
            assert!(!cap.is_en_passant());
        }
    }

    #[test]
    fn flags() {
        assert!(Move::new(Square::E1, Square::G1, Move::KING_CASTLE).is_castle());
        assert!(Move::new(Square::E1, Square::C1, Move::QUEEN_CASTLE).is_castle());
        let ep = Move::new(Square::E5, Square::D6, Move::EN_PASSANT);
        assert!(ep.is_en_passant() && ep.is_capture() && !ep.is_promotion());
        assert_eq!(Move::NULL.to_uci(), "0000");
        assert!(Move::new(Square::G1, Square::F3, Move::QUIET).is_quiet());
    }
}
