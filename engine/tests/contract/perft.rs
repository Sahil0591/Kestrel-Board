//! Perft contract: node counts must match the published values exactly.

use kestrel_engine::board::Board;
use kestrel_engine::perft::{perft, perft_divide};

pub const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
pub const KIWIPETE: &str = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1";
pub const POSITION_3: &str = "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1";
pub const POSITION_4: &str = "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1";
pub const POSITION_5: &str = "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8";

/// The five perft positions.
pub const ALL: [&str; 5] = [START, KIWIPETE, POSITION_3, POSITION_4, POSITION_5];

fn check(fen: &str, expected: &[u64]) {
    let mut board = Board::from_fen(fen).unwrap();
    for (i, &nodes) in expected.iter().enumerate() {
        let depth = i as u32 + 1;
        assert_eq!(perft(&mut board, depth), nodes, "{fen} depth {depth}");
    }
    assert_eq!(board.to_fen(), fen, "perft must leave the board unchanged");
}

#[test]
fn perft_startpos() {
    check(START, &[20, 400, 8_902, 197_281, 4_865_609]);
}

#[test]
fn perft_kiwipete() {
    check(KIWIPETE, &[48, 2_039, 97_862, 4_085_603]);
}

#[test]
fn perft_position_3() {
    check(POSITION_3, &[14, 191, 2_812, 43_238, 674_624]);
}

#[test]
fn perft_position_4() {
    check(POSITION_4, &[6, 264, 9_467, 422_333]);
}

#[test]
fn perft_position_5() {
    check(POSITION_5, &[44, 1_486, 62_379, 2_103_487]);
}

#[test]
fn perft_divide_sums_to_perft() {
    let mut board = Board::from_fen(KIWIPETE).unwrap();
    let divide = perft_divide(&mut board, 3);
    assert_eq!(divide.len(), 48);
    assert_eq!(divide.iter().map(|(_, n)| n).sum::<u64>(), 97_862);
}

/// Deeper counts. Run manually in release mode: `cargo test --release -- --ignored`.
#[test]
#[ignore]
fn perft_deep() {
    let mut board = Board::from_fen(START).unwrap();
    let t = std::time::Instant::now();
    let nodes = perft(&mut board, 6);
    let secs = t.elapsed().as_secs_f64();
    println!(
        "startpos perft(6) = {nodes} in {secs:.2} s ({:.1} Mnps)",
        nodes as f64 / secs / 1e6
    );
    assert_eq!(nodes, 119_060_324);
    check(KIWIPETE, &[48, 2_039, 97_862, 4_085_603, 193_690_690]);
    check(POSITION_3, &[14, 191, 2_812, 43_238, 674_624, 11_030_083]);
    check(POSITION_4, &[6, 264, 9_467, 422_333, 15_833_292]);
    check(POSITION_5, &[44, 1_486, 62_379, 2_103_487, 89_941_194]);
}
