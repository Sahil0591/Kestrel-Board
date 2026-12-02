//! `kestrel bench`: searches a fixed set of positions to a fixed depth and prints the total node
//! count. The count is a fingerprint of the search (Stockfish convention: every engine commit
//! carries `Bench: <number>`), so it must be deterministic: no time limits, and the
//! transposition table, killers and history are cleared before every position.

use std::sync::atomic::AtomicBool;

use crate::board::Board;
use crate::clock::now_ms;
use crate::search::{Limits, Searcher};

/// Default bench depth.
pub const BENCH_DEPTH: u32 = 10;
/// Hash size used by the bench, in MB.
pub const BENCH_HASH_MB: usize = 16;

/// The bench positions: openings, middlegames and endgames, including the perft suite.
pub const POSITIONS: [&str; 12] = [
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
    "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
    "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
    "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8",
    "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10",
    "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
    "r2q1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R2Q1RK1 w - - 0 10",
    "2r3k1/pp3pp1/4p2p/3pP3/3P4/P4N2/1P3PPP/2R3K1 b - - 0 25",
    "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1",
    "8/8/4k3/8/2P5/3K4/8/8 w - - 0 1",
    "8/5pk1/6p1/7p/7P/6P1/5PK1/3r4 b - - 0 40",
];

/// Runs the bench at `depth` (default [`BENCH_DEPTH`]), printing one line per position, then
/// `Bench: <nodes>` and the speed. Returns the total node count.
pub fn run(depth: Option<u32>, out: &mut dyn FnMut(&str)) -> u64 {
    let depth = depth.unwrap_or(BENCH_DEPTH).clamp(1, 64);
    let mut searcher = Searcher::new(BENCH_HASH_MB);
    let stop = AtomicBool::new(false);
    let limits = Limits {
        depth: Some(depth),
        ..Limits::default()
    };
    let start = now_ms();
    let mut total = 0;
    for (i, fen) in POSITIONS.iter().enumerate() {
        let board = Board::from_fen(fen).expect("bench FEN is valid");
        searcher.clear();
        let result = searcher.search(&board, &limits, &stop, &mut |_| {});
        total += result.nodes;
        let best = result
            .best_move
            .map_or("(none)".to_string(), |m| m.to_uci());
        out(&format!(
            "info string position {} nodes {} bestmove {}",
            i + 1,
            result.nodes,
            best
        ));
    }
    let ms = (now_ms() - start).max(1.0);
    out(&format!("Bench: {total}"));
    out(&format!(
        "info string depth {depth} time {} ms nps {}",
        ms as u64,
        (total as f64 * 1000.0 / ms) as u64
    ));
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bench_is_deterministic() {
        let a = run(Some(4), &mut |_| {});
        let b = run(Some(4), &mut |_| {});
        assert_eq!(a, b);
        assert!(a > 0);
    }
}
