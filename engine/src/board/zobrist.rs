//! Zobrist hashing keys.
//!
//! Keys come from a fixed-seed splitmix64 generator evaluated at compile time, so hashes are the
//! same on every platform and every run.
//!
//! The hash is the XOR of:
//! - one key per (piece, square) for every piece on the board,
//! - [`Keys::side`] when Black is to move,
//! - one key per castling-rights combination (16 entries, the empty set maps to 0),
//! - the en passant file key, **only when an en passant capture is pseudo-legally possible**: an
//!   en passant square is set and a pawn of the side to move attacks it (the Polyglot convention).
//!   Positions that differ only by an unusable en passant square therefore hash the same, which is
//!   what repetition detection needs.

/// All Zobrist keys.
pub struct Keys {
    /// Indexed by `[Piece::index()][Square::index()]`.
    pub pieces: [[u64; 64]; 12],
    /// XORed in when Black is to move.
    pub side: u64,
    /// Indexed by `CastlingRights::index()`.
    pub castling: [u64; 16],
    /// Indexed by the en passant file `0..8`.
    pub ep_file: [u64; 8],
}

const fn splitmix64(state: &mut u64) -> u64 {
    *state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut z = *state;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

const fn build() -> Keys {
    let mut state = 0x4B45_5354_5245_4C5A; // fixed seed
    let mut pieces = [[0u64; 64]; 12];
    let mut p = 0;
    while p < 12 {
        let mut sq = 0;
        while sq < 64 {
            pieces[p][sq] = splitmix64(&mut state);
            sq += 1;
        }
        p += 1;
    }
    let side = splitmix64(&mut state);
    let mut castling = [0u64; 16];
    let mut c = 1;
    while c < 16 {
        castling[c] = splitmix64(&mut state);
        c += 1;
    }
    let mut ep_file = [0u64; 8];
    let mut f = 0;
    while f < 8 {
        ep_file[f] = splitmix64(&mut state);
        f += 1;
    }
    Keys {
        pieces,
        side,
        castling,
        ep_file,
    }
}

/// The global key set.
pub static KEYS: Keys = build();

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_distinct_and_non_zero() {
        let mut all: Vec<u64> = KEYS.pieces.iter().flatten().copied().collect();
        all.push(KEYS.side);
        all.extend(&KEYS.castling[1..]);
        all.extend(&KEYS.ep_file);
        assert!(all.iter().all(|&k| k != 0));
        let n = all.len();
        all.sort_unstable();
        all.dedup();
        assert_eq!(all.len(), n);
        assert_eq!(KEYS.castling[0], 0);
    }
}
