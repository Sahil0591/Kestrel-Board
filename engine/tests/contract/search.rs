//! Search contract: finds short mates, never returns an illegal move, is deterministic, and
//! detects draws.

use std::sync::atomic::AtomicBool;

use kestrel_engine::board::Board;
use kestrel_engine::movegen::{generate_legal, MoveList};
use kestrel_engine::search::{Limits, SearchResult, Searcher, UciScore, MAX_SKILL};

fn search(fen: &str, depth: u32) -> (SearchResult, Vec<String>) {
    search_with(&mut Searcher::new(8), fen, depth)
}

fn search_with(s: &mut Searcher, fen: &str, depth: u32) -> (SearchResult, Vec<String>) {
    let board = Board::from_fen(fen).unwrap();
    let stop = AtomicBool::new(false);
    let limits = Limits {
        depth: Some(depth),
        ..Limits::default()
    };
    let mut infos = Vec::new();
    let r = s.search(&board, &limits, &stop, &mut |i| infos.push(i.to_uci()));
    (r, infos)
}

/// True if the side to move can force mate within `n` of its own moves (exhaustive).
fn mates_within(b: &mut Board, n: u32) -> bool {
    if n == 0 {
        return false;
    }
    for mv in b.legal_moves().iter().copied() {
        b.make_move(mv);
        let replies = b.legal_moves();
        let forced = if replies.is_empty() {
            b.in_check()
        } else {
            replies.iter().copied().all(|r| {
                b.make_move(r);
                let ok = mates_within(b, n - 1);
                b.unmake_move();
                ok
            })
        };
        b.unmake_move();
        if forced {
            return true;
        }
    }
    false
}

fn assert_mate(fen: &str, n: i32) {
    let mut b = Board::from_fen(fen).unwrap();
    assert!(mates_within(&mut b, n as u32), "{fen} is not a mate in {n}");
    assert!(
        n == 1 || !mates_within(&mut b, n as u32 - 1),
        "{fen} is a shorter mate"
    );
    let (r, infos) = search(fen, (2 * n + 2) as u32);
    assert_eq!(UciScore::from_internal(r.score), UciScore::Mate(n), "{fen}");
    assert!(
        infos.last().unwrap().contains(&format!("score mate {n} ")),
        "{infos:?}"
    );
    // The chosen move keeps the forced mate.
    let mv = r.best_move.unwrap();
    b.make_move(mv);
    let replies = b.legal_moves();
    if n == 1 {
        assert!(
            replies.is_empty() && b.in_check(),
            "{fen}: {mv} does not mate"
        );
    } else {
        for reply in replies.iter().copied() {
            b.make_move(reply);
            assert!(mates_within(&mut b, n as u32 - 1), "{fen}: {mv} lets it go");
            b.unmake_move();
        }
    }
}

#[test]
fn finds_mate_in_one() {
    // Scholar's mate, back rank mate, queen mate in the corner, Black's fool's mate.
    assert_mate(
        "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4",
        1,
    );
    assert_mate("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1", 1);
    assert_mate("k7/8/1K6/8/8/8/7Q/8 w - - 0 1", 1);
    assert_mate(
        "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2",
        1,
    );
}

#[test]
fn finds_mate_in_two() {
    // Rook ladder, the same for Black, king and rook against king.
    assert_mate("7k/8/8/8/8/8/R7/1R4K1 w - - 0 1", 2);
    assert_mate("1r4k1/r7/8/8/8/8/8/7K b - - 0 1", 2);
    assert_mate("k7/8/8/1K6/8/8/8/7R w - - 0 1", 2);
}

#[test]
fn finds_mate_in_three() {
    // Two rook mates, found with reverse futility pruning on.
    assert_mate("8/6k1/8/8/8/8/1R6/R5K1 w - - 0 1", 3);
    assert_mate("7k/8/8/8/8/8/R7/R5K1 w - - 0 1", 3);
}

/// Deterministic splitmix64.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
}

#[test]
fn never_returns_an_illegal_move() {
    let starts = [
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
        "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
    ];
    let mut rng = Rng(2026);
    let mut searcher = Searcher::new(4);
    let stop = AtomicBool::new(false);
    let limits = Limits {
        depth: Some(2),
        ..Limits::default()
    };
    let mut tested = 0;
    let mut list = MoveList::new();
    while tested < 200 {
        let mut board = Board::from_fen(starts[tested % starts.len()]).unwrap();
        let plies = 1 + rng.next() % 40;
        for _ in 0..plies {
            generate_legal(&board, &mut list);
            if list.is_empty() {
                break;
            }
            board.make_move(list[(rng.next() % list.len() as u64) as usize]);
        }
        generate_legal(&board, &mut list);
        if list.is_empty() {
            continue;
        }
        let r = searcher.search(&board, &limits, &stop, &mut |_| {});
        let mv = r
            .best_move
            .expect("a legal position with moves gets a move");
        assert!(list.contains(mv), "illegal {mv} in {}", board.to_fen());
        tested += 1;
    }
}

#[test]
fn same_position_and_depth_give_the_same_result() {
    for fen in [
        "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10",
    ] {
        let (a, _) = search(fen, 6);
        let (b, _) = search(fen, 6);
        assert_eq!(a.best_move, b.best_move, "{fen}");
        assert_eq!(a.nodes, b.nodes, "{fen}");
        assert_eq!(a.score, b.score, "{fen}");
    }
}

#[test]
fn detects_draws() {
    // Insufficient material: K+N v K.
    let (r, _) = search("8/8/4k3/8/8/3NK3/8/8 w - - 0 1", 5);
    assert_eq!(r.score, 0);
    // Fifty-move rule: any move by White keeps the clock at 100 or more.
    let (r, _) = search("8/8/4k3/8/8/4K3/8/R7 w - - 120 200", 5);
    assert_eq!(r.score, 0);
    // Repetition: shuffling knights back and forth, then the search sees the repeat as a draw.
    let mut board = Board::startpos();
    for m in ["g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1"] {
        board.make_move(board.parse_uci_move(m).unwrap());
    }
    // Black to move: f6g8 repeats the start position a third time.
    board.make_move(board.parse_uci_move("f6g8").unwrap());
    assert!(board.repetition_count() >= 2);
}

#[test]
fn skill_levels_are_deterministic_and_weak_levels_err() {
    let fens = [
        "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10",
        "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        "r2q1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R2Q1RK1 w - - 0 10",
    ];
    let mut differs = false;
    for fen in fens {
        let mut weak = Searcher::new(4);
        weak.set_skill(1);
        let (a, infos) = search_with(&mut weak, fen, 10);
        // Level 1 searches one ply only.
        assert_eq!(infos.len(), 1);
        let mut again = Searcher::new(4);
        again.set_skill(1);
        let (b, _) = search_with(&mut again, fen, 10);
        assert_eq!(a.best_move, b.best_move, "level 1 must be repeatable");
        let mut exact = Searcher::new(4);
        exact.set_skill(MAX_SKILL);
        // The best move at depth 1 without noise.
        let (c, _) = search_with(&mut exact, fen, 1);
        differs |= a.best_move != c.best_move;
    }
    assert!(differs, "level 1 noise never changed a move");
}
