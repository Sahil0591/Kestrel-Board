//! FEN parsing and printing.

use super::types::{CastlingRights, Color, Piece, PieceType, Square};
use super::Board;
use std::fmt;

/// Why a FEN string was rejected.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FenError {
    /// Fewer than 4 or more than 6 space-separated fields.
    FieldCount(usize),
    /// The piece placement field is malformed (bad letter, wrong rank length or rank count).
    Placement(String),
    /// Each side must have exactly one king.
    KingCount,
    /// Pawns may not stand on the first or last rank.
    PawnOnBackRank,
    /// Side to move is not `w` or `b`.
    SideToMove(String),
    /// Castling field is not `-` or a combination of `KQkq`.
    Castling(String),
    /// En passant field is not `-` or a square on the correct rank.
    EnPassant(String),
    /// Halfmove clock or fullmove number is not a valid number.
    Counter(String),
    /// The side not to move is in check, so the position cannot arise.
    OpponentInCheck,
}

impl fmt::Display for FenError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FenError::FieldCount(n) => write!(f, "expected 4 to 6 FEN fields, found {n}"),
            FenError::Placement(s) => write!(f, "bad piece placement: {s}"),
            FenError::KingCount => write!(f, "each side needs exactly one king"),
            FenError::PawnOnBackRank => write!(f, "pawn on the first or last rank"),
            FenError::SideToMove(s) => write!(f, "bad side to move: {s}"),
            FenError::Castling(s) => write!(f, "bad castling field: {s}"),
            FenError::EnPassant(s) => write!(f, "bad en passant field: {s}"),
            FenError::Counter(s) => write!(f, "bad move counter: {s}"),
            FenError::OpponentInCheck => write!(f, "the side not to move is in check"),
        }
    }
}

impl std::error::Error for FenError {}

impl Board {
    /// Parses a FEN string. The halfmove and fullmove fields are optional (default `0 1`).
    ///
    /// Castling rights whose king or rook is not on its home square are dropped. The en passant
    /// square is kept as given (if it is on the correct rank), whether or not a capture is possible.
    pub fn from_fen(fen: &str) -> Result<Board, FenError> {
        let fields: Vec<&str> = fen.split_whitespace().collect();
        if !(4..=6).contains(&fields.len()) {
            return Err(FenError::FieldCount(fields.len()));
        }
        let mut b = Board::empty();

        let ranks: Vec<&str> = fields[0].split('/').collect();
        if ranks.len() != 8 {
            return Err(FenError::Placement(format!(
                "expected 8 ranks, found {}",
                ranks.len()
            )));
        }
        for (i, rank_str) in ranks.iter().enumerate() {
            let rank = 7 - i as u8;
            let mut file = 0u8;
            for c in rank_str.chars() {
                if let Some(d) = c.to_digit(10) {
                    if !(1..=8).contains(&d) {
                        return Err(FenError::Placement(format!("bad digit {c}")));
                    }
                    file += d as u8;
                } else {
                    let p = Piece::from_char(c)
                        .ok_or_else(|| FenError::Placement(format!("bad piece letter {c}")))?;
                    if file >= 8 {
                        return Err(FenError::Placement(format!("rank {} too long", rank + 1)));
                    }
                    b.put(Square::new(file, rank), p);
                    file += 1;
                }
                if file > 8 {
                    return Err(FenError::Placement(format!("rank {} too long", rank + 1)));
                }
            }
            if file != 8 {
                return Err(FenError::Placement(format!("rank {} too short", rank + 1)));
            }
        }
        for c in Color::ALL {
            if b.pieces_of(c, PieceType::King).popcount() != 1 {
                return Err(FenError::KingCount);
            }
        }
        if (b.pieces(PieceType::Pawn) & (super::Bitboard::RANK_1 | super::Bitboard::RANK_8)).any() {
            return Err(FenError::PawnOnBackRank);
        }

        b.side = match fields[1] {
            "w" => Color::White,
            "b" => Color::Black,
            s => return Err(FenError::SideToMove(s.to_string())),
        };

        if fields[2] != "-" {
            for c in fields[2].chars() {
                let flag = match c {
                    'K' => CastlingRights::WHITE_KING,
                    'Q' => CastlingRights::WHITE_QUEEN,
                    'k' => CastlingRights::BLACK_KING,
                    'q' => CastlingRights::BLACK_QUEEN,
                    _ => return Err(FenError::Castling(fields[2].to_string())),
                };
                if b.castling.has(flag) {
                    return Err(FenError::Castling(fields[2].to_string()));
                }
                b.castling.0 |= flag;
            }
            if fields[2].is_empty() {
                return Err(FenError::Castling(String::new()));
            }
        }
        let home = |sq: Square, color: Color, kind: PieceType| {
            b.piece_on(sq) == Some(Piece::new(color, kind))
        };
        let mut keep = 0u8;
        for (flag, king, rook, color) in [
            (
                CastlingRights::WHITE_KING,
                Square::E1,
                Square::H1,
                Color::White,
            ),
            (
                CastlingRights::WHITE_QUEEN,
                Square::E1,
                Square::A1,
                Color::White,
            ),
            (
                CastlingRights::BLACK_KING,
                Square::E8,
                Square::H8,
                Color::Black,
            ),
            (
                CastlingRights::BLACK_QUEEN,
                Square::E8,
                Square::A8,
                Color::Black,
            ),
        ] {
            if home(king, color, PieceType::King) && home(rook, color, PieceType::Rook) {
                keep |= flag;
            }
        }
        b.castling.0 &= keep;

        if fields[3] != "-" {
            let sq = Square::from_name(fields[3])
                .ok_or_else(|| FenError::EnPassant(fields[3].to_string()))?;
            let expected_rank = if b.side == Color::White { 5 } else { 2 };
            if sq.rank() != expected_rank {
                return Err(FenError::EnPassant(fields[3].to_string()));
            }
            b.ep = Some(sq);
        }

        let counter = |i: usize, default: u32| -> Result<u32, FenError> {
            match fields.get(i) {
                None => Ok(default),
                Some(s) => s.parse().map_err(|_| FenError::Counter(s.to_string())),
            }
        };
        b.halfmove = counter(4, 0)?;
        b.fullmove = counter(5, 1)?.max(1);
        b.plies_from_null = b.halfmove;

        let them = !b.side;
        if b.is_square_attacked(b.king_square(them), b.side) {
            return Err(FenError::OpponentInCheck);
        }

        b.hash = b.compute_hash_from_scratch();
        Ok(b)
    }

    /// Prints the position as a FEN string.
    pub fn to_fen(&self) -> String {
        let mut s = String::with_capacity(90);
        for rank in (0..8).rev() {
            let mut empty = 0;
            for file in 0..8 {
                match self.piece_on(Square::new(file, rank)) {
                    Some(p) => {
                        if empty > 0 {
                            s.push(char::from(b'0' + empty));
                            empty = 0;
                        }
                        s.push(p.char());
                    }
                    None => empty += 1,
                }
            }
            if empty > 0 {
                s.push(char::from(b'0' + empty));
            }
            if rank > 0 {
                s.push('/');
            }
        }
        let side = if self.side == Color::White { 'w' } else { 'b' };
        let ep = self.ep.map_or("-".to_string(), |sq| sq.to_string());
        format!(
            "{s} {side} {} {ep} {} {}",
            self.castling, self.halfmove, self.fullmove
        )
    }
}

impl fmt::Display for Board {
    /// Board diagram (rank 8 at the top) followed by the FEN.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for rank in (0..8).rev() {
            for file in 0..8 {
                let c = self
                    .piece_on(Square::new(file, rank))
                    .map_or('.', |p| p.char());
                write!(f, "{c} ")?;
            }
            writeln!(f)?;
        }
        write!(f, "{}", self.to_fen())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips() {
        for fen in [
            super::super::START_FEN,
            "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
            "rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3",
            "8/8/8/8/8/8/8/K6k b - - 42 99",
        ] {
            assert_eq!(Board::from_fen(fen).unwrap().to_fen(), fen);
        }
    }

    #[test]
    fn optional_counters() {
        let b = Board::from_fen("8/8/8/8/8/8/8/K6k w - -").unwrap();
        assert_eq!(b.halfmove_clock(), 0);
        assert_eq!(b.fullmove_number(), 1);
    }

    #[test]
    fn errors() {
        let bad = [
            ("", FenError::FieldCount(0)),
            ("8/8/8/8/8/8/8/K6k w", FenError::FieldCount(2)),
            ("8/8/8/8/8/8/8/K6k w - - 0 1 x", FenError::FieldCount(7)),
            (
                "8/8/8/8/8/8/K6k w - - 0 1",
                FenError::Placement(String::new()),
            ),
            (
                "8/8/8/8/8/8/8/K6kk w - - 0 1",
                FenError::Placement(String::new()),
            ),
            (
                "8/8/8/8/8/8/8/K5k w - - 0 1",
                FenError::Placement(String::new()),
            ),
            (
                "8/8/8/8/8/8/8/K6x w - - 0 1",
                FenError::Placement(String::new()),
            ),
            ("8/8/8/8/8/8/8/K7 w - - 0 1", FenError::KingCount),
            ("8/8/8/8/8/8/8/KK5k w - - 0 1", FenError::KingCount),
            ("P7/8/8/8/8/8/8/K6k w - - 0 1", FenError::PawnOnBackRank),
            (
                "8/8/8/8/8/8/8/K6k x - - 0 1",
                FenError::SideToMove("x".into()),
            ),
            (
                "8/8/8/8/8/8/8/K6k w KX - 0 1",
                FenError::Castling("KX".into()),
            ),
            (
                "8/8/8/8/8/8/8/K6k w - e4 0 1",
                FenError::EnPassant("e4".into()),
            ),
            (
                "8/8/8/8/8/8/8/K6k w - e3 0 1",
                FenError::EnPassant("e3".into()),
            ),
            ("8/8/8/8/8/8/8/K6k w - - x 1", FenError::Counter("x".into())),
            ("8/8/8/8/8/8/8/K5Rk w - - 0 1", FenError::OpponentInCheck),
        ];
        for (fen, expected) in bad {
            let err = Board::from_fen(fen).unwrap_err();
            let same_kind = std::mem::discriminant(&err) == std::mem::discriminant(&expected);
            assert!(same_kind, "{fen}: got {err:?}, expected {expected:?}");
            if !matches!(expected, FenError::Placement(_)) {
                assert_eq!(err, expected, "{fen}");
            }
            assert!(!err.to_string().is_empty());
        }
    }

    #[test]
    fn castling_rights_without_pieces_are_dropped() {
        let b = Board::from_fen("4k3/8/8/8/8/8/8/4K2R w KQkq - 0 1").unwrap();
        assert_eq!(b.castling_rights().to_string(), "K");
    }
}
