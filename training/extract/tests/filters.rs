use kestrel_extract::{process_line, Outcome};

fn record(fen: &str, pvs: &str) -> String {
    format!(r#"{{"fen":"{fen}","evals":[{{"pvs":[{pvs}],"knodes":100,"depth":20}}]}}"#)
}

#[test]
fn keeps_a_quiet_position_with_white_relative_score() {
    // The example record from the Lichess database page.
    let line = r#"{"fen":"2bq1rk1/pr3ppn/1p2p3/7P/2pP1B1P/2P5/PPQ2PB1/R3R1K1 w - -","evals":[{"pvs":[{"cp":311,"line":"g2e4 f7f5 e4b7 c8b7"}],"knodes":206765,"depth":36}]}"#;
    assert_eq!(
        process_line(line),
        Outcome::Kept(
            "2bq1rk1/pr3ppn/1p2p3/7P/2pP1B1P/2P5/PPQ2PB1/R3R1K1 w - - 0 1 | 311 | 0.5".into()
        )
    );
}

#[test]
fn black_to_move_keeps_the_score_unchanged() {
    let fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -";
    let out = process_line(&record(fen, r#"{"cp":-25,"line":"e7e5"}"#));
    assert_eq!(out, Outcome::Kept(format!("{fen} 0 1 | -25 | 0.5")));
}

#[test]
fn uses_the_deepest_evaluation() {
    let line = r#"{"fen":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -","evals":[{"pvs":[{"cp":10,"line":"d2d4"}],"knodes":1,"depth":10},{"pvs":[{"cp":30,"line":"e2e4"}],"knodes":9,"depth":40},{"pvs":[{"cp":20,"line":"g1f3"}],"knodes":5,"depth":30}]}"#;
    match process_line(line) {
        Outcome::Kept(s) => assert!(s.ends_with("| 30 | 0.5"), "{s}"),
        other => panic!("{other:?}"),
    }
}

#[test]
fn skips_mates_extremes_checks_and_tactical_moves() {
    let start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";
    assert_eq!(
        process_line(&record(start, r#"{"mate":3,"line":"e2e4"}"#)),
        Outcome::Mate
    );
    assert_eq!(
        process_line(&record(start, r#"{"cp":3001,"line":"e2e4"}"#)),
        Outcome::Extreme
    );
    let check = "rnbqkbnr/ppppp1pp/8/5p1Q/4P3/8/PPPP1PPP/RNB1KBNR b KQkq -";
    assert_eq!(
        process_line(&record(check, r#"{"cp":-300,"line":"g7g6"}"#)),
        Outcome::InCheck
    );
    let capture = "rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -";
    assert_eq!(
        process_line(&record(capture, r#"{"cp":40,"line":"e4d5"}"#)),
        Outcome::Tactical
    );
    let promo = "8/4P3/8/8/8/8/k7/4K3 w - -";
    assert_eq!(
        process_line(&record(promo, r#"{"cp":900,"line":"e7e8q"}"#)),
        Outcome::Tactical
    );
}

#[test]
fn reads_castling_written_as_king_takes_rook() {
    let fen = "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP3P/PPP2PP1/R1BQK1NR b KQkq -";
    let out = process_line(&record(fen, r#"{"cp":6,"line":"e8h8 g1f3"}"#));
    assert_eq!(out, Outcome::Kept(format!("{fen} 0 1 | 6 | 0.5")));
}

#[test]
fn does_not_rewrite_a_rook_move_from_e1() {
    // The rook on e1 captures on h1; the king stands on g2, so this is not castling.
    let fen = "k7/8/8/8/8/8/6K1/4R2n w - -";
    let out = process_line(&record(fen, r#"{"cp":300,"line":"e1h1"}"#));
    assert_eq!(out, Outcome::Tactical);
}

#[test]
fn rejects_malformed_input() {
    let start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";
    assert_eq!(process_line("not json"), Outcome::Malformed);
    let crowded = "k7/pppppppp/8/PPPPpPPP/1pppPppp/8/PPPPPPPP/K7 b - -";
    assert_eq!(
        process_line(&record(crowded, r#"{"cp":36,"line":"a8b8"}"#)),
        Outcome::Malformed
    );
    assert_eq!(
        process_line(&record(start, r#"{"cp":10,"line":"e2e5"}"#)),
        Outcome::Malformed
    );
    assert_eq!(
        process_line(&record("bad fen", r#"{"cp":10,"line":"e2e4"}"#)),
        Outcome::Malformed
    );
}
