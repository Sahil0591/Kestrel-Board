//! Bitboard board representation with incremental Zobrist hashing, make and unmake.
//!
//! [`Board`] keeps one bitboard per piece type and per colour plus a square-to-piece mailbox.
//! Moves are applied with [`Board::make_move`] and taken back with [`Board::unmake_move`]; an
//! internal undo stack restores everything, including the hash, exactly.

pub mod attacks;
pub mod bitboard;
mod fen;
mod magics;
pub mod moves;
pub mod types;
pub mod zobrist;

pub use attacks::{
    bishop_attacks, king_attacks, knight_attacks, pawn_attacks, queen_attacks, rook_attacks,
};
pub use bitboard::Bitboard;
pub use fen::FenError;
pub use moves::Move;
pub use types::{CastlingRights, Color, Piece, PieceType, Square};

use crate::movegen::{generate_legal, MoveList};
use zobrist::KEYS;

/// FEN of the standard starting position.
pub const START_FEN: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/// Everything `unmake_move` needs that cannot be recomputed from the move itself.
#[derive(Clone, Copy, Debug)]
struct Undo {
    mv: Move,
    captured: Option<Piece>,
    castling: CastlingRights,
    ep: Option<Square>,
    halfmove: u32,
    plies_from_null: u32,
    hash: u64,
}

/// A chess position plus the history of moves made on it (for unmake and repetition detection).
#[derive(Clone, Debug)]
pub struct Board {
    pieces: [Bitboard; 6],
    colors: [Bitboard; 2],
    mailbox: [Option<Piece>; 64],
    side: Color,
    castling: CastlingRights,
    ep: Option<Square>,
    halfmove: u32,
    fullmove: u32,
    hash: u64,
    plies_from_null: u32,
    history: Vec<Undo>,
}

/// Castling rights kept when a piece moves from or to each square (rook and king home squares
/// clear the matching rights).
const CASTLE_MASK: [u8; 64] = {
    let mut m = [15u8; 64];
    m[Square::A1.index()] = 15 & !CastlingRights::WHITE_QUEEN;
    m[Square::H1.index()] = 15 & !CastlingRights::WHITE_KING;
    m[Square::E1.index()] = 15 & !(CastlingRights::WHITE_KING | CastlingRights::WHITE_QUEEN);
    m[Square::A8.index()] = 15 & !CastlingRights::BLACK_QUEEN;
    m[Square::H8.index()] = 15 & !CastlingRights::BLACK_KING;
    m[Square::E8.index()] = 15 & !(CastlingRights::BLACK_KING | CastlingRights::BLACK_QUEEN);
    m
};

impl Board {
    fn empty() -> Board {
        Board {
            pieces: [Bitboard::EMPTY; 6],
            colors: [Bitboard::EMPTY; 2],
            mailbox: [None; 64],
            side: Color::White,
            castling: CastlingRights::NONE,
            ep: None,
            halfmove: 0,
            fullmove: 1,
            hash: 0,
            plies_from_null: 0,
            history: Vec::with_capacity(256),
        }
    }

    /// The standard starting position.
    pub fn startpos() -> Board {
        Board::from_fen(START_FEN).expect("start FEN is valid")
    }

    // ---- accessors ----

    /// Side to move.
    #[inline]
    pub fn side_to_move(&self) -> Color {
        self.side
    }

    /// The piece on `sq`, if any.
    #[inline]
    pub fn piece_on(&self, sq: Square) -> Option<Piece> {
        self.mailbox[sq.index()]
    }

    /// All pieces of type `kind`, both colours.
    #[inline]
    pub fn pieces(&self, kind: PieceType) -> Bitboard {
        self.pieces[kind.index()]
    }

    /// All pieces of `color`.
    #[inline]
    pub fn colors(&self, color: Color) -> Bitboard {
        self.colors[color.index()]
    }

    /// Pieces of type `kind` belonging to `color`.
    #[inline]
    pub fn pieces_of(&self, color: Color, kind: PieceType) -> Bitboard {
        self.pieces[kind.index()] & self.colors[color.index()]
    }

    /// Every occupied square.
    #[inline]
    pub fn occupancy(&self) -> Bitboard {
        self.colors[0] | self.colors[1]
    }

    /// Square of `color`'s king.
    #[inline]
    pub fn king_square(&self, color: Color) -> Square {
        self.pieces_of(color, PieceType::King)
            .lsb()
            .expect("every position has both kings")
    }

    /// Current castling rights.
    #[inline]
    pub fn castling_rights(&self) -> CastlingRights {
        self.castling
    }

    /// En passant target square (set after every double push, as in FEN), if any.
    #[inline]
    pub fn ep_square(&self) -> Option<Square> {
        self.ep
    }

    /// Plies since the last capture or pawn move (fifty-move rule counter).
    #[inline]
    pub fn halfmove_clock(&self) -> u32 {
        self.halfmove
    }

    /// Full move number, starting at 1 and incremented after Black moves.
    #[inline]
    pub fn fullmove_number(&self) -> u32 {
        self.fullmove
    }

    /// Incrementally maintained Zobrist hash (see [`zobrist`] for the convention).
    #[inline]
    pub fn hash(&self) -> u64 {
        self.hash
    }

    /// Number of moves (including null moves) made on this board that can still be unmade.
    #[inline]
    pub fn ply_count(&self) -> usize {
        self.history.len()
    }

    /// The last move made, or `None` if no move has been made.
    pub fn last_move(&self) -> Option<Move> {
        self.history.last().map(|u| u.mv)
    }

    // ---- attacks ----

    /// Pieces of both colours attacking `sq`, computed with occupancy `occ`.
    #[inline]
    pub fn attackers_to(&self, sq: Square, occ: Bitboard) -> Bitboard {
        let rooks = self.pieces(PieceType::Rook) | self.pieces(PieceType::Queen);
        let bishops = self.pieces(PieceType::Bishop) | self.pieces(PieceType::Queen);
        (pawn_attacks(Color::White, sq) & self.pieces_of(Color::Black, PieceType::Pawn))
            | (pawn_attacks(Color::Black, sq) & self.pieces_of(Color::White, PieceType::Pawn))
            | (knight_attacks(sq) & self.pieces(PieceType::Knight))
            | (king_attacks(sq) & self.pieces(PieceType::King))
            | (rook_attacks(sq, occ) & rooks)
            | (bishop_attacks(sq, occ) & bishops)
    }

    /// True if any piece of `by` attacks `sq`.
    #[inline]
    pub fn is_square_attacked(&self, sq: Square, by: Color) -> bool {
        (self.attackers_to(sq, self.occupancy()) & self.colors(by)).any()
    }

    /// Enemy pieces giving check to the side to move.
    #[inline]
    pub fn checkers(&self) -> Bitboard {
        let us = self.side;
        self.attackers_to(self.king_square(us), self.occupancy()) & self.colors(!us)
    }

    /// True if the side to move is in check.
    #[inline]
    pub fn in_check(&self) -> bool {
        self.checkers().any()
    }

    // ---- move helpers ----

    /// True if `mv` captures something (including en passant).
    #[inline]
    pub fn is_capture(&self, mv: Move) -> bool {
        mv.is_capture()
    }

    /// Type of the piece `mv` captures (a pawn for en passant), or `None` for non-captures.
    /// Must be called before the move is made.
    #[inline]
    pub fn captured_piece(&self, mv: Move) -> Option<PieceType> {
        if mv.is_en_passant() {
            Some(PieceType::Pawn)
        } else if mv.is_capture() {
            self.piece_on(mv.to()).map(|p| p.kind)
        } else {
            None
        }
    }

    /// Type of the piece making `mv`. Must be called before the move is made.
    #[inline]
    pub fn moved_piece(&self, mv: Move) -> Option<PieceType> {
        self.piece_on(mv.from()).map(|p| p.kind)
    }

    /// Finds the legal move with UCI notation `uci` (e.g. `e2e4`, `e7e8q`, `e1g1`).
    pub fn parse_uci_move(&self, uci: &str) -> Option<Move> {
        let uci = uci.trim().to_ascii_lowercase();
        let mut list = MoveList::new();
        generate_legal(self, &mut list);
        list.iter().copied().find(|m| m.to_uci() == uci)
    }

    /// All legal moves in this position.
    pub fn legal_moves(&self) -> MoveList {
        let mut list = MoveList::new();
        generate_legal(self, &mut list);
        list
    }

    // ---- draws ----

    /// True for K v K, K + minor v K, and K + B v K + B with both bishops on the same colour.
    pub fn has_insufficient_material(&self) -> bool {
        let heavy = self.pieces(PieceType::Pawn)
            | self.pieces(PieceType::Rook)
            | self.pieces(PieceType::Queen);
        if heavy.any() {
            return false;
        }
        let minors = self.pieces(PieceType::Knight) | self.pieces(PieceType::Bishop);
        match minors.popcount() {
            0 | 1 => true,
            2 => {
                let bishops = self.pieces(PieceType::Bishop);
                let one_each = self.pieces_of(Color::White, PieceType::Bishop).popcount() == 1
                    && self.pieces_of(Color::Black, PieceType::Bishop).popcount() == 1;
                one_each
                    && ((bishops & Bitboard::LIGHT_SQUARES).is_empty()
                        || (bishops & Bitboard::DARK_SQUARES).is_empty())
            }
            _ => false,
        }
    }

    /// How many earlier positions in the history equal the current one. Only looks back
    /// `halfmove_clock` plies (an irreversible move ends the window) and never past a null move.
    pub fn repetition_count(&self) -> usize {
        let limit = (self.halfmove.min(self.plies_from_null) as usize).min(self.history.len());
        let len = self.history.len();
        (4..=limit)
            .step_by(2)
            .filter(|&k| self.history[len - k].hash == self.hash)
            .count()
    }

    /// True if the current position occurred before (a twofold repetition, which search treats
    /// as a draw). Use `repetition_count() >= 2` for the threefold rule.
    pub fn is_repetition(&self) -> bool {
        self.repetition_count() > 0
    }

    /// True if the fifty-move rule allows a draw claim (100 plies without capture or pawn move).
    pub fn is_fifty_move_draw(&self) -> bool {
        self.halfmove >= 100
    }

    // ---- hashing ----

    /// True if the side to move has a pawn attacking the en passant square, i.e. the en passant
    /// file is part of the hash.
    #[inline]
    fn ep_is_hashed(&self) -> bool {
        match self.ep {
            Some(ep) => {
                (pawn_attacks(!self.side, ep) & self.pieces_of(self.side, PieceType::Pawn)).any()
            }
            None => false,
        }
    }

    /// Computes the Zobrist hash from scratch. Always equals [`Board::hash`]; used by tests.
    pub fn compute_hash_from_scratch(&self) -> u64 {
        let mut h = 0;
        for sq in Square::all() {
            if let Some(p) = self.piece_on(sq) {
                h ^= KEYS.pieces[p.index()][sq.index()];
            }
        }
        if self.side == Color::Black {
            h ^= KEYS.side;
        }
        h ^= KEYS.castling[self.castling.index()];
        if self.ep_is_hashed() {
            h ^= KEYS.ep_file[self.ep.unwrap().file() as usize];
        }
        h
    }

    // ---- make / unmake ----

    #[inline]
    fn put(&mut self, sq: Square, p: Piece) {
        let bb = Bitboard::from_square(sq);
        self.pieces[p.kind.index()] |= bb;
        self.colors[p.color.index()] |= bb;
        self.mailbox[sq.index()] = Some(p);
    }

    #[inline]
    fn remove(&mut self, sq: Square, p: Piece) {
        let bb = Bitboard::from_square(sq);
        self.pieces[p.kind.index()] ^= bb;
        self.colors[p.color.index()] ^= bb;
        self.mailbox[sq.index()] = None;
    }

    #[inline]
    fn put_hashed(&mut self, sq: Square, p: Piece) {
        self.put(sq, p);
        self.hash ^= KEYS.pieces[p.index()][sq.index()];
    }

    #[inline]
    fn remove_hashed(&mut self, sq: Square, p: Piece) {
        self.remove(sq, p);
        self.hash ^= KEYS.pieces[p.index()][sq.index()];
    }

    /// Rook from and to squares for a castling move whose king lands on `king_to`.
    #[inline]
    fn castle_rook_squares(king_to: Square) -> (Square, Square) {
        match king_to {
            Square::G1 => (Square::H1, Square::F1),
            Square::C1 => (Square::A1, Square::D1),
            Square::G8 => (Square::H8, Square::F8),
            _ => (Square::A8, Square::D8),
        }
    }

    /// Plays `mv`, which must be legal in this position (as produced by move generation or
    /// [`Board::parse_uci_move`]). Undo it with [`Board::unmake_move`].
    pub fn make_move(&mut self, mv: Move) {
        let us = self.side;
        let them = !us;
        let from = mv.from();
        let to = mv.to();
        let piece = self.mailbox[from.index()].expect("make_move: no piece on from square");
        debug_assert_eq!(piece.color, us);

        let mut undo = Undo {
            mv,
            captured: None,
            castling: self.castling,
            ep: self.ep,
            halfmove: self.halfmove,
            plies_from_null: self.plies_from_null,
            hash: self.hash,
        };

        if self.ep_is_hashed() {
            self.hash ^= KEYS.ep_file[self.ep.unwrap().file() as usize];
        }
        self.ep = None;

        if mv.is_en_passant() {
            let cap_sq = Square::new(to.file(), from.rank());
            let cap = Piece::new(them, PieceType::Pawn);
            self.remove_hashed(cap_sq, cap);
            undo.captured = Some(cap);
        } else if mv.is_capture() {
            let cap = self.mailbox[to.index()].expect("make_move: capture of empty square");
            self.remove_hashed(to, cap);
            undo.captured = Some(cap);
        }

        self.remove_hashed(from, piece);
        match mv.promotion() {
            Some(kind) => self.put_hashed(to, Piece::new(us, kind)),
            None => self.put_hashed(to, piece),
        }

        if mv.is_castle() {
            let (rf, rt) = Self::castle_rook_squares(to);
            let rook = Piece::new(us, PieceType::Rook);
            self.remove_hashed(rf, rook);
            self.put_hashed(rt, rook);
        }

        let new_castling =
            CastlingRights(self.castling.0 & CASTLE_MASK[from.index()] & CASTLE_MASK[to.index()]);
        if new_castling != self.castling {
            self.hash ^= KEYS.castling[self.castling.index()] ^ KEYS.castling[new_castling.index()];
            self.castling = new_castling;
        }

        if piece.kind == PieceType::Pawn || undo.captured.is_some() {
            self.halfmove = 0;
        } else {
            self.halfmove += 1;
        }
        self.plies_from_null += 1;
        if us == Color::Black {
            self.fullmove += 1;
        }

        self.side = them;
        self.hash ^= KEYS.side;

        if mv.is_double_push() {
            self.ep = Some(Square::new(from.file(), (from.rank() + to.rank()) / 2));
            if self.ep_is_hashed() {
                self.hash ^= KEYS.ep_file[from.file() as usize];
            }
        }

        self.history.push(undo);
    }

    /// Takes back the last move made with [`Board::make_move`]. Panics if there is none, or if
    /// the last action was a null move (use [`Board::unmake_null_move`]).
    pub fn unmake_move(&mut self) {
        let undo = self.history.pop().expect("unmake_move: no move to undo");
        let mv = undo.mv;
        assert!(!mv.is_null(), "unmake_move called after make_null_move");
        self.side = !self.side;
        let us = self.side;
        let from = mv.from();
        let to = mv.to();

        let moved = self.mailbox[to.index()].expect("unmake_move: no piece on to square");
        self.remove(to, moved);
        let original = if mv.is_promotion() {
            Piece::new(us, PieceType::Pawn)
        } else {
            moved
        };
        self.put(from, original);

        if let Some(cap) = undo.captured {
            let cap_sq = if mv.is_en_passant() {
                Square::new(to.file(), from.rank())
            } else {
                to
            };
            self.put(cap_sq, cap);
        }

        if mv.is_castle() {
            let (rf, rt) = Self::castle_rook_squares(to);
            let rook = Piece::new(us, PieceType::Rook);
            self.remove(rt, rook);
            self.put(rf, rook);
        }

        if us == Color::Black {
            self.fullmove -= 1;
        }
        self.castling = undo.castling;
        self.ep = undo.ep;
        self.halfmove = undo.halfmove;
        self.plies_from_null = undo.plies_from_null;
        self.hash = undo.hash;
    }

    /// Passes the turn (for null-move pruning). Must not be called while in check.
    /// Undo it with [`Board::unmake_null_move`].
    pub fn make_null_move(&mut self) {
        debug_assert!(!self.in_check(), "null move while in check");
        self.history.push(Undo {
            mv: Move::NULL,
            captured: None,
            castling: self.castling,
            ep: self.ep,
            halfmove: self.halfmove,
            plies_from_null: self.plies_from_null,
            hash: self.hash,
        });
        if self.ep_is_hashed() {
            self.hash ^= KEYS.ep_file[self.ep.unwrap().file() as usize];
        }
        self.ep = None;
        self.halfmove += 1;
        self.plies_from_null = 0;
        if self.side == Color::Black {
            self.fullmove += 1;
        }
        self.side = !self.side;
        self.hash ^= KEYS.side;
    }

    /// Takes back a null move made with [`Board::make_null_move`].
    pub fn unmake_null_move(&mut self) {
        let undo = self
            .history
            .pop()
            .expect("unmake_null_move: nothing to undo");
        assert!(
            undo.mv.is_null(),
            "unmake_null_move called after a real move"
        );
        self.side = !self.side;
        if self.side == Color::Black {
            self.fullmove -= 1;
        }
        self.castling = undo.castling;
        self.ep = undo.ep;
        self.halfmove = undo.halfmove;
        self.plies_from_null = undo.plies_from_null;
        self.hash = undo.hash;
    }
}

impl Default for Board {
    fn default() -> Board {
        Board::startpos()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn play(board: &mut Board, moves: &str) {
        for m in moves.split_whitespace() {
            let mv = board
                .parse_uci_move(m)
                .unwrap_or_else(|| panic!("illegal move {m}"));
            board.make_move(mv);
        }
    }

    #[test]
    fn startpos_basics() {
        let b = Board::startpos();
        assert_eq!(b.side_to_move(), Color::White);
        assert_eq!(b.occupancy().popcount(), 32);
        assert_eq!(b.king_square(Color::White), Square::E1);
        assert_eq!(
            b.piece_on(Square::D8),
            Some(Piece::new(Color::Black, PieceType::Queen))
        );
        assert!(!b.in_check());
        assert_eq!(b.legal_moves().len(), 20);
        assert_eq!(b.hash(), b.compute_hash_from_scratch());
    }

    #[test]
    fn make_unmake_restores_everything() {
        let mut b =
            Board::from_fen("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1")
                .unwrap();
        let before = b.to_fen();
        let hash = b.hash();
        for mv in b.legal_moves().iter().copied() {
            b.make_move(mv);
            assert_eq!(b.hash(), b.compute_hash_from_scratch(), "after {mv}");
            b.unmake_move();
            assert_eq!(b.to_fen(), before, "after undoing {mv}");
            assert_eq!(b.hash(), hash);
        }
    }

    #[test]
    fn castling_moves_rook_and_clears_rights() {
        let mut b = Board::from_fen("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1").unwrap();
        play(&mut b, "e1g1");
        assert_eq!(
            b.piece_on(Square::F1),
            Some(Piece::new(Color::White, PieceType::Rook))
        );
        assert_eq!(b.castling_rights().to_string(), "kq");
        play(&mut b, "e8c8");
        assert_eq!(
            b.piece_on(Square::D8),
            Some(Piece::new(Color::Black, PieceType::Rook))
        );
        assert_eq!(b.to_fen(), "2kr3r/8/8/8/8/8/8/R4RK1 w - - 2 2");
    }

    #[test]
    fn capturing_a_rook_clears_its_right() {
        let mut b = Board::from_fen("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1").unwrap();
        play(&mut b, "a1a8");
        assert_eq!(b.castling_rights().to_string(), "Kk");
    }

    #[test]
    fn en_passant_capture_and_hash_convention() {
        let mut b = Board::startpos();
        play(&mut b, "e2e4");
        // No black pawn can take on e3, so the en passant file is not hashed.
        assert_eq!(b.ep_square(), Some(Square::E3));
        let same =
            Board::from_fen("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1").unwrap();
        assert_eq!(b.hash(), same.hash());
        play(&mut b, "a7a6 e4e5 d7d5");
        assert_eq!(b.ep_square(), Some(Square::D6));
        assert_eq!(b.hash(), b.compute_hash_from_scratch());
        let mv = b.parse_uci_move("e5d6").unwrap();
        assert!(mv.is_en_passant());
        assert_eq!(b.captured_piece(mv), Some(PieceType::Pawn));
        b.make_move(mv);
        assert_eq!(b.piece_on(Square::D5), None);
        assert_eq!(b.hash(), b.compute_hash_from_scratch());
    }

    #[test]
    fn captured_piece_helper() {
        let b = Board::from_fen("4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1").unwrap();
        let mv = b.parse_uci_move("e4d5").unwrap();
        assert!(b.is_capture(mv));
        assert_eq!(b.captured_piece(mv), Some(PieceType::Queen));
        assert_eq!(b.moved_piece(mv), Some(PieceType::Pawn));
        let quiet = b.parse_uci_move("e4e5").unwrap();
        assert_eq!(b.captured_piece(quiet), None);
    }

    #[test]
    fn insufficient_material() {
        let cases = [
            ("8/8/4k3/8/8/4K3/8/8 w - - 0 1", true),
            ("8/8/4k3/8/8/4K3/5N2/8 w - - 0 1", true),
            ("8/8/4k3/8/8/4K3/5B2/8 w - - 0 1", true),
            ("8/8/4kb2/8/8/4K3/8/8 w - - 0 1", true),
            // bishops on the same colour (f1 and c4 are both light squares)
            ("8/8/4k3/8/2b5/4K3/8/5B2 w - - 0 1", true),
            // bishops on opposite colours
            ("8/8/4k3/8/2b5/4K3/8/4B3 w - - 0 1", false),
            ("8/8/4k3/8/8/4K3/4NN2/8 w - - 0 1", false),
            ("8/8/4kn2/8/8/4K3/5N2/8 w - - 0 1", false),
            ("8/8/4k3/8/8/4K3/4P3/8 w - - 0 1", false),
            ("8/8/4k3/8/8/4K3/4R3/8 w - - 0 1", false),
            ("8/8/4k3/8/8/4K3/4Q3/8 w - - 0 1", false),
        ];
        for (fen, expected) in cases {
            assert_eq!(
                Board::from_fen(fen).unwrap().has_insufficient_material(),
                expected,
                "{fen}"
            );
        }
    }

    #[test]
    fn repetition_detection() {
        let mut b = Board::startpos();
        assert_eq!(b.repetition_count(), 0);
        play(&mut b, "g1f3 g8f6 f3g1 f6g8");
        assert_eq!(b.repetition_count(), 1);
        assert!(b.is_repetition());
        play(&mut b, "g1f3 g8f6 f3g1 f6g8");
        assert_eq!(b.repetition_count(), 2);
        // A pawn move resets the window: earlier positions can never recur.
        play(&mut b, "e2e4 e7e5 g1f3 g8f6 f3g1 f6g8");
        assert_eq!(b.repetition_count(), 1);
        b.unmake_move();
        assert_eq!(b.repetition_count(), 0);
    }

    #[test]
    fn repetition_ignores_positions_before_a_null_move() {
        let mut b = Board::startpos();
        play(&mut b, "g1f3 g8f6 f3g1 f6g8 g1f3");
        b.make_null_move();
        play(&mut b, "f3g1");
        b.make_null_move();
        // Same position as at the start (White to move), but reached through null moves.
        assert_eq!(b.hash(), Board::startpos().hash());
        assert_eq!(b.repetition_count(), 0);
        b.unmake_null_move();
        b.unmake_move();
        b.unmake_null_move();
        assert_eq!(b.hash(), b.compute_hash_from_scratch());
    }

    #[test]
    fn null_move_round_trip() {
        let mut b = Board::startpos();
        play(&mut b, "e2e4 d7d5 e4e5 f7f5");
        let fen = b.to_fen();
        let hash = b.hash();
        b.make_null_move();
        assert_eq!(b.side_to_move(), Color::Black);
        assert_eq!(b.ep_square(), None);
        assert_eq!(b.hash(), b.compute_hash_from_scratch());
        b.unmake_null_move();
        assert_eq!(b.to_fen(), fen);
        assert_eq!(b.hash(), hash);
    }

    #[test]
    fn fifty_move_counter() {
        let mut b = Board::from_fen("4k3/8/8/8/8/8/8/4K2R w - - 99 80").unwrap();
        assert!(!b.is_fifty_move_draw());
        play(&mut b, "h1h2");
        assert!(b.is_fifty_move_draw());
    }
}
