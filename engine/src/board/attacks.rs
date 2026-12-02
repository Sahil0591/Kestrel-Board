//! Attack tables: leapers as compile-time constants, sliders via fancy magic bitboards.
//!
//! The slider lookup tables (about 840 KB) plus the `between` and `line` tables are filled once,
//! on first use, through a `OnceLock`. That takes well under a millisecond in release builds.

use super::bitboard::Bitboard;
use super::magics::{
    relevant_mask, slider_attacks_slow, BISHOP_DIRS, BISHOP_MAGICS, ROOK_DIRS, ROOK_MAGICS,
};
use super::types::{Color, Square};
use std::sync::OnceLock;

const fn leaper_table(steps: [(i8, i8); 8]) -> [u64; 64] {
    let mut table = [0u64; 64];
    let mut sq = 0;
    while sq < 64 {
        let (f, r) = ((sq % 8) as i8, (sq / 8) as i8);
        let mut i = 0;
        while i < 8 {
            let (nf, nr) = (f + steps[i].0, r + steps[i].1);
            if nf >= 0 && nf < 8 && nr >= 0 && nr < 8 {
                table[sq] |= 1u64 << (nr * 8 + nf);
            }
            i += 1;
        }
        sq += 1;
    }
    table
}

const fn pawn_table(color: Color) -> [u64; 64] {
    let mut table = [0u64; 64];
    let mut sq = 0;
    while sq < 64 {
        let bb = 1u64 << sq;
        let not_a = !Bitboard::FILE_A.0;
        let not_h = !Bitboard::FILE_H.0;
        table[sq] = match color {
            Color::White => (bb & not_a) << 7 | (bb & not_h) << 9,
            Color::Black => (bb & not_a) >> 9 | (bb & not_h) >> 7,
        };
        sq += 1;
    }
    table
}

static KNIGHT: [u64; 64] = leaper_table([
    (1, 2),
    (2, 1),
    (2, -1),
    (1, -2),
    (-1, -2),
    (-2, -1),
    (-2, 1),
    (-1, 2),
]);
static KING: [u64; 64] = leaper_table([
    (1, 0),
    (1, 1),
    (0, 1),
    (-1, 1),
    (-1, 0),
    (-1, -1),
    (0, -1),
    (1, -1),
]);
static PAWN: [[u64; 64]; 2] = [pawn_table(Color::White), pawn_table(Color::Black)];

/// Squares a knight on `sq` attacks.
#[inline]
pub fn knight_attacks(sq: Square) -> Bitboard {
    Bitboard(KNIGHT[sq.index()])
}

/// Squares a king on `sq` attacks.
#[inline]
pub fn king_attacks(sq: Square) -> Bitboard {
    Bitboard(KING[sq.index()])
}

/// Squares a pawn of `color` on `sq` attacks (diagonally forward).
#[inline]
pub fn pawn_attacks(color: Color, sq: Square) -> Bitboard {
    Bitboard(PAWN[color.index()][sq.index()])
}

#[derive(Clone, Copy)]
struct Magic {
    mask: u64,
    magic: u64,
    shift: u32,
    offset: usize,
}

impl Magic {
    #[inline]
    fn index(&self, occ: Bitboard) -> usize {
        self.offset + ((occ.0 & self.mask).wrapping_mul(self.magic) >> self.shift) as usize
    }
}

struct Tables {
    rook: [Magic; 64],
    bishop: [Magic; 64],
    attacks: Vec<u64>,
    between: Vec<[u64; 64]>,
    line: Vec<[u64; 64]>,
}

fn build_magics(magics: &[u64; 64], dirs: &[(i8, i8); 4], attacks: &mut Vec<u64>) -> [Magic; 64] {
    let mut out = [Magic {
        mask: 0,
        magic: 0,
        shift: 0,
        offset: 0,
    }; 64];
    for sq in 0..64 {
        let mask = relevant_mask(sq, dirs);
        let bits = mask.count_ones();
        let m = Magic {
            mask,
            magic: magics[sq],
            shift: 64 - bits,
            offset: attacks.len(),
        };
        attacks.resize(attacks.len() + (1 << bits), u64::MAX);
        let mut sub = 0u64;
        loop {
            let a = slider_attacks_slow(sq, sub, dirs);
            let slot = &mut attacks[m.index(Bitboard(sub))];
            assert!(*slot == u64::MAX || *slot == a, "bad magic for square {sq}");
            *slot = a;
            sub = sub.wrapping_sub(mask) & mask;
            if sub == 0 {
                break;
            }
        }
        out[sq] = m;
    }
    out
}

fn tables() -> &'static Tables {
    static TABLES: OnceLock<Tables> = OnceLock::new();
    TABLES.get_or_init(|| {
        let mut attacks = Vec::with_capacity(102_400 + 5_248);
        let rook = build_magics(&ROOK_MAGICS, &ROOK_DIRS, &mut attacks);
        let bishop = build_magics(&BISHOP_MAGICS, &BISHOP_DIRS, &mut attacks);
        let mut between = vec![[0u64; 64]; 64];
        let mut line = vec![[0u64; 64]; 64];
        for a in 0..64 {
            for b in 0..64 {
                if a == b {
                    continue;
                }
                let bit_a = 1u64 << a;
                let bit_b = 1u64 << b;
                for dirs in [&ROOK_DIRS, &BISHOP_DIRS] {
                    if slider_attacks_slow(a, 0, dirs) & bit_b != 0 {
                        line[a][b] = (slider_attacks_slow(a, 0, dirs)
                            & slider_attacks_slow(b, 0, dirs))
                            | bit_a
                            | bit_b;
                        between[a][b] = slider_attacks_slow(a, bit_b, dirs)
                            & slider_attacks_slow(b, bit_a, dirs);
                    }
                }
            }
        }
        Tables {
            rook,
            bishop,
            attacks,
            between,
            line,
        }
    })
}

/// Forces the lookup tables to be built now instead of on first use.
pub fn init() {
    tables();
}

/// Squares a bishop on `sq` attacks with occupancy `occ` (the first blocker on each ray is included).
#[inline]
pub fn bishop_attacks(sq: Square, occ: Bitboard) -> Bitboard {
    let t = tables();
    Bitboard(t.attacks[t.bishop[sq.index()].index(occ)])
}

/// Squares a rook on `sq` attacks with occupancy `occ` (the first blocker on each ray is included).
#[inline]
pub fn rook_attacks(sq: Square, occ: Bitboard) -> Bitboard {
    let t = tables();
    Bitboard(t.attacks[t.rook[sq.index()].index(occ)])
}

/// Squares a queen on `sq` attacks with occupancy `occ`.
#[inline]
pub fn queen_attacks(sq: Square, occ: Bitboard) -> Bitboard {
    bishop_attacks(sq, occ) | rook_attacks(sq, occ)
}

/// Squares strictly between `a` and `b` if they share a rank, file or diagonal, else empty.
#[inline]
pub fn between(a: Square, b: Square) -> Bitboard {
    Bitboard(tables().between[a.index()][b.index()])
}

/// The full board-wide line through `a` and `b` (both included) if they are aligned, else empty.
#[inline]
pub fn line(a: Square, b: Square) -> Bitboard {
    Bitboard(tables().line[a.index()][b.index()])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leapers() {
        assert_eq!(knight_attacks(Square::A1).popcount(), 2);
        assert_eq!(knight_attacks(Square::E4).popcount(), 8);
        assert_eq!(king_attacks(Square::A1).popcount(), 3);
        assert_eq!(king_attacks(Square::E4).popcount(), 8);
        assert_eq!(
            pawn_attacks(Color::White, Square::E4),
            Bitboard::EMPTY.with(Square::D5).with(Square::F5)
        );
        assert_eq!(
            pawn_attacks(Color::Black, Square::A5),
            Bitboard::from_square(Square::B4)
        );
        assert!(pawn_attacks(Color::White, Square::H8).is_empty());
    }

    #[test]
    fn sliders_match_slow_reference() {
        let mut state = 0x1234_5678_9ABC_DEF1u64;
        for _ in 0..2000 {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            let occ = state & (state >> 3);
            for sq in Square::all() {
                assert_eq!(
                    rook_attacks(sq, Bitboard(occ)).0,
                    slider_attacks_slow(sq.index(), occ, &ROOK_DIRS)
                );
                assert_eq!(
                    bishop_attacks(sq, Bitboard(occ)).0,
                    slider_attacks_slow(sq.index(), occ, &BISHOP_DIRS)
                );
            }
        }
    }

    #[test]
    fn between_and_line() {
        assert_eq!(
            between(Square::A1, Square::D4),
            Bitboard::EMPTY.with(Square::B2).with(Square::C3)
        );
        assert!(between(Square::A1, Square::B3).is_empty());
        assert!(between(Square::A1, Square::B2).is_empty());
        assert_eq!(line(Square::A1, Square::C3).popcount(), 8);
        assert_eq!(line(Square::E1, Square::E4).popcount(), 8);
        assert!(line(Square::A1, Square::B3).is_empty());
    }
}
