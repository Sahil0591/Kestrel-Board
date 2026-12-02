//! Zobrist contract: the incremental hash always equals the hash computed from scratch, and
//! unmake restores it exactly. FEN round-trips for the perft positions.

use crate::perft::ALL;
use kestrel_engine::board::Board;
use kestrel_engine::movegen::{generate_legal, MoveList};

/// Deterministic splitmix64 generator for the playouts.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

fn assert_hash(board: &Board, context: &str) {
    assert_eq!(
        board.hash(),
        board.compute_hash_from_scratch(),
        "{context}: {}",
        board.to_fen()
    );
}

/// Plays random legal moves (with occasional null moves), checking the hash after every make and
/// every unmake, then unwinds and checks that every earlier hash and FEN comes back exactly.
fn playout(fen: &str, rng: &mut Rng, plies: usize) {
    let mut board = Board::from_fen(fen).unwrap();
    assert_hash(&board, "initial");
    let mut stack: Vec<(u64, String, bool)> = Vec::new();
    let mut list = MoveList::new();
    for _ in 0..plies {
        let before = (board.hash(), board.to_fen());
        if !board.in_check() && rng.below(8) == 0 {
            board.make_null_move();
            assert_hash(&board, "after null move");
            board.unmake_null_move();
            assert_hash(&board, "after null move undo");
            assert_eq!((board.hash(), board.to_fen()), before, "null move undo");
            board.make_null_move();
            stack.push((before.0, before.1, true));
            continue;
        }
        generate_legal(&board, &mut list);
        if list.is_empty() {
            break;
        }
        let mv = list[rng.below(list.len())];
        board.make_move(mv);
        assert_hash(&board, &format!("after {mv}"));
        board.unmake_move();
        assert_hash(&board, &format!("after undoing {mv}"));
        assert_eq!((board.hash(), board.to_fen()), before, "undo of {mv}");
        board.make_move(mv);
        stack.push((before.0, before.1, false));
    }
    while let Some((hash, fen, null)) = stack.pop() {
        if null {
            board.unmake_null_move();
        } else {
            board.unmake_move();
        }
        assert_hash(&board, "unwinding");
        assert_eq!(board.hash(), hash);
        assert_eq!(board.to_fen(), fen);
    }
}

#[test]
fn incremental_hash_matches_scratch_in_random_playouts() {
    let mut rng = Rng(0x5EED_CAFE_F00D_0001);
    for fen in ALL {
        for _ in 0..40 {
            playout(fen, &mut rng, 120);
        }
    }
}

#[test]
fn unmake_restores_hash_at_every_root_move() {
    for fen in ALL {
        let mut board = Board::from_fen(fen).unwrap();
        let hash = board.hash();
        let mut list = MoveList::new();
        generate_legal(&board, &mut list);
        for &mv in list.iter() {
            board.make_move(mv);
            assert_hash(&board, &format!("{fen} after {mv}"));
            board.unmake_move();
            assert_eq!(board.hash(), hash);
        }
    }
}

#[test]
fn transpositions_hash_equal() {
    let mut a = Board::startpos();
    let mut b = Board::startpos();
    for m in ["g1f3", "g8f6", "b1c3", "b8c6"] {
        a.make_move(a.parse_uci_move(m).unwrap());
    }
    for m in ["b1c3", "b8c6", "g1f3", "g8f6"] {
        b.make_move(b.parse_uci_move(m).unwrap());
    }
    assert_eq!(a.hash(), b.hash());
    assert_ne!(a.hash(), Board::startpos().hash());
}

#[test]
fn fen_round_trips() {
    for fen in ALL {
        assert_eq!(Board::from_fen(fen).unwrap().to_fen(), fen);
    }
}
