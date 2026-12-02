//! Perft: counts leaf nodes of the legal move tree to verify move generation.

use crate::board::{Board, Move};
use crate::movegen::{generate_legal, MoveList};

/// Number of leaf nodes `depth` plies below `board`. Depth 1 is counted in bulk (the length of the
/// legal move list), without making the moves.
pub fn perft(board: &mut Board, depth: u32) -> u64 {
    if depth == 0 {
        return 1;
    }
    let mut list = MoveList::new();
    generate_legal(board, &mut list);
    if depth == 1 {
        return list.len() as u64;
    }
    let mut nodes = 0;
    for &mv in list.iter() {
        board.make_move(mv);
        nodes += perft(board, depth - 1);
        board.unmake_move();
    }
    nodes
}

/// Perft split by root move: `(move, leaf count below it)` for every legal move, in generation
/// order. Useful for finding move generation bugs by comparing with another engine.
pub fn perft_divide(board: &mut Board, depth: u32) -> Vec<(Move, u64)> {
    let mut list = MoveList::new();
    generate_legal(board, &mut list);
    list.iter()
        .map(|&mv| {
            board.make_move(mv);
            let n = perft(board, depth.saturating_sub(1));
            board.unmake_move();
            (mv, n)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shallow_startpos() {
        let mut b = Board::startpos();
        assert_eq!(perft(&mut b, 0), 1);
        assert_eq!(perft(&mut b, 1), 20);
        assert_eq!(perft(&mut b, 2), 400);
        let divide = perft_divide(&mut b, 2);
        assert_eq!(divide.len(), 20);
        assert_eq!(divide.iter().map(|(_, n)| n).sum::<u64>(), 400);
        assert_eq!(b.to_fen(), crate::board::START_FEN);
    }
}
