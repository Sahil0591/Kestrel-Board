//! Turns records of the Lichess evaluation database (one JSON object per line) into
//! training lines in bullet's text format, `<FEN> | <score> | <result>`, with the score in
//! centipawns from White's point of view. The filters and their reasons are in
//! `docs/research/4-nnue.md` (section 6); the line format is part of the network contract
//! in `docs/ML_PIPELINE.md` (section 2).

use kestrel_engine::board::{Board, Square};
use serde::Deserialize;

/// Positions whose score is further from zero than this are skipped.
pub const MAX_SCORE: i32 = 3000;

#[derive(Deserialize)]
struct Record {
    fen: String,
    evals: Vec<Eval>,
}

#[derive(Deserialize)]
struct Eval {
    depth: u32,
    pvs: Vec<Pv>,
}

#[derive(Deserialize)]
struct Pv {
    cp: Option<i32>,
    mate: Option<i32>,
    line: Option<String>,
}

/// What happened to one input line.
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Kept, as a training line without a newline.
    Kept(String),
    /// Not valid JSON, no evaluation, an unreadable FEN or move, or more than 32 pieces.
    Malformed,
    /// The best line ends in a forced mate.
    Mate,
    /// The score is beyond [`MAX_SCORE`].
    Extreme,
    /// The side to move is in check.
    InCheck,
    /// The best move is a capture or a promotion.
    Tactical,
}

/// Lichess writes castling as the king taking its own rook (`e1h1`); Kestrel expects the
/// king's two-square move (`e1g1`). A king on e1 or e8 never moves to a corner otherwise, but
/// a queen or rook there can, so the move is only rewritten when the king is the mover.
fn standard_castling<'a>(board: &Board, mv: &'a str) -> &'a str {
    let king = board.king_square(board.side_to_move());
    match (mv, king) {
        ("e1h1", Square::E1) => "e1g1",
        ("e1a1", Square::E1) => "e1c1",
        ("e8h8", Square::E8) => "e8g8",
        ("e8a8", Square::E8) => "e8c8",
        _ => mv,
    }
}

/// Processes one line of the database.
pub fn process_line(line: &str) -> Outcome {
    let Ok(record) = serde_json::from_str::<Record>(line) else {
        return Outcome::Malformed;
    };
    // The deepest evaluation and its first line, as Lichess recommends.
    let Some(eval) = record
        .evals
        .iter()
        .filter(|e| !e.pvs.is_empty())
        .max_by_key(|e| e.depth)
    else {
        return Outcome::Malformed;
    };
    let pv = &eval.pvs[0];
    if pv.mate.is_some() {
        return Outcome::Mate;
    }
    let Some(cp) = pv.cp else {
        return Outcome::Malformed;
    };
    if cp.abs() > MAX_SCORE {
        return Outcome::Extreme;
    }
    let Ok(board) = Board::from_fen(&record.fen) else {
        return Outcome::Malformed;
    };
    // Set-up positions on the analysis board can hold more pieces than a game ever can;
    // bullet's 32-byte record has room for 32.
    if board.occupancy().popcount() > 32 {
        return Outcome::Malformed;
    }
    if board.in_check() {
        return Outcome::InCheck;
    }
    let first = pv.line.as_deref().and_then(|l| l.split_whitespace().next());
    let Some(mv) = first.and_then(|m| board.parse_uci_move(standard_castling(&board, m))) else {
        return Outcome::Malformed;
    };
    if mv.is_capture() || mv.is_promotion() {
        return Outcome::Tactical;
    }
    Outcome::Kept(format!("{} | {} | 0.5", board.to_fen(), cp))
}
