//! Self-play data generation for NNUE training (`kestrel datagen`, `docs/ML_PIPELINE.md`
//! section 3).
//!
//! Kestrel plays itself with a fixed node budget per move, from openings made of a few random
//! moves. Every position whose search did not end in a capture, a promotion or a mate score,
//! and whose side to move is not in check, is written as a training line in bullet's text
//! format, `<FEN> | <score> | <result>`, with the score in centipawns and the result both from
//! White's point of view, so the same converter as for the Lichess data reads it.

use std::io::{self, Write};
use std::sync::atomic::AtomicBool;

use crate::board::{Board, Color};
use crate::search::{Limits, Searcher};

/// Settings for one `datagen` run.
#[derive(Clone, Debug)]
pub struct Config {
    /// Number of games to play.
    pub games: u64,
    /// Node budget per move.
    pub nodes: u64,
    /// Seed of the random openings: different processes need different seeds.
    pub seed: u64,
    /// Random plies played from the starting position (8 or 9, so either side starts).
    pub random_plies: u32,
}

impl Default for Config {
    fn default() -> Config {
        Config {
            games: 1000,
            nodes: 5000,
            seed: 1,
            random_plies: 8,
        }
    }
}

/// Positions whose score is further from zero than this are not written (as in the
/// Lichess extractor).
const MAX_SCORE: i32 = 3000;
/// An opening whose score after the random moves is further from zero than this is replaced.
const MAX_OPENING_SCORE: i32 = 1000;
/// A game is adjudicated as won when the score stays at or beyond this for
/// [`WIN_PLIES`] plies in a row, from the same side's point of view.
const WIN_SCORE: i32 = 2500;
const WIN_PLIES: u32 = 4;
/// A game is adjudicated as drawn after [`DRAW_FROM_PLY`] when the score stays within
/// [`DRAW_SCORE`] of zero for [`DRAW_PLIES`] plies in a row.
const DRAW_FROM_PLY: u32 = 160;
const DRAW_SCORE: i32 = 10;
const DRAW_PLIES: u32 = 12;
/// Games longer than this are drawn.
const MAX_PLIES: u32 = 400;

/// Counts for a finished run.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Stats {
    /// Games played.
    pub games: u64,
    /// Training lines written.
    pub positions: u64,
    /// Games won by White.
    pub white_wins: u64,
    /// Drawn games.
    pub draws: u64,
    /// Games won by Black.
    pub black_wins: u64,
}

/// A small, fast generator (xorshift64*): reproducible openings without a dependency.
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Rng {
        Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }

    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        (self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 32) as usize % n
    }
}

/// Plays `config.games` games and writes their training lines to `out`. `report` gets a
/// progress line every 100 games.
pub fn run(
    config: &Config,
    out: &mut dyn Write,
    report: &mut dyn FnMut(&str),
) -> io::Result<Stats> {
    let mut rng = Rng::new(config.seed);
    let mut searcher = Searcher::new(16);
    let mut stats = Stats::default();
    let mut lines = Vec::new();
    for _ in 0..config.games {
        let result = play_game(&mut searcher, &mut rng, config, &mut lines);
        for (fen, score) in &lines {
            writeln!(out, "{fen} | {score} | {result:.1}")?;
        }
        stats.games += 1;
        stats.positions += lines.len() as u64;
        match result {
            r if r > 0.75 => stats.white_wins += 1,
            r if r < 0.25 => stats.black_wins += 1,
            _ => stats.draws += 1,
        }
        if stats.games % 100 == 0 {
            report(&format!(
                "games {} positions {} white {} draws {} black {}",
                stats.games, stats.positions, stats.white_wins, stats.draws, stats.black_wins
            ));
        }
    }
    out.flush()?;
    Ok(stats)
}

/// Score of `board` with the node budget, from the side to move's view, and the best move.
fn search(searcher: &mut Searcher, board: &Board, nodes: u64) -> (i32, Option<crate::board::Move>) {
    let stop = AtomicBool::new(false);
    let limits = Limits {
        nodes: Some(nodes),
        ..Limits::default()
    };
    let r = searcher.search(board, &limits, &stop, &mut |_| {});
    (r.score, r.best_move)
}

/// A random opening: `random_plies` or one more random legal moves from the start, with a
/// playable score. Tries again until one is found.
fn opening(searcher: &mut Searcher, rng: &mut Rng, config: &Config) -> Board {
    loop {
        let mut board = Board::startpos();
        let plies = config.random_plies + rng.below(2) as u32;
        let mut ok = true;
        for _ in 0..plies {
            let moves = board.legal_moves();
            if moves.is_empty() {
                ok = false;
                break;
            }
            board.make_move(moves[rng.below(moves.len())]);
        }
        if !ok || board.legal_moves().is_empty() {
            continue;
        }
        searcher.clear();
        let (score, _) = search(searcher, &board, config.nodes);
        if score.abs() <= MAX_OPENING_SCORE {
            return board;
        }
    }
}

/// Plays one game into `lines` (FEN and White-relative score) and returns the result from
/// White's point of view.
fn play_game(
    searcher: &mut Searcher,
    rng: &mut Rng,
    config: &Config,
    lines: &mut Vec<(String, i32)>,
) -> f32 {
    lines.clear();
    let mut board = opening(searcher, rng, config);
    searcher.clear();
    let mut win_run = 0u32;
    let mut win_side = 0i32;
    let mut draw_run = 0u32;
    for ply in 0..MAX_PLIES {
        if board.legal_moves().is_empty() {
            return if board.in_check() {
                // The side to move is mated.
                if board.side_to_move() == Color::White {
                    0.0
                } else {
                    1.0
                }
            } else {
                0.5
            };
        }
        if board.is_fifty_move_draw()
            || board.repetition_count() >= 2
            || board.has_insufficient_material()
        {
            return 0.5;
        }
        let (score, best) = search(searcher, &board, config.nodes);
        let best = best.expect("a legal move exists");
        let white_score = if board.side_to_move() == Color::White {
            score
        } else {
            -score
        };

        if !board.in_check()
            && !best.is_capture()
            && !best.is_promotion()
            && score.abs() <= MAX_SCORE
        {
            lines.push((board.to_fen(), white_score));
        }

        // Adjudication, always from White's point of view.
        if white_score.abs() >= WIN_SCORE {
            let side = white_score.signum();
            win_run = if side == win_side { win_run + 1 } else { 1 };
            win_side = side;
            if win_run >= WIN_PLIES {
                return if side > 0 { 1.0 } else { 0.0 };
            }
        } else {
            win_run = 0;
            win_side = 0;
        }
        if ply >= DRAW_FROM_PLY && white_score.abs() <= DRAW_SCORE {
            draw_run += 1;
            if draw_run >= DRAW_PLIES {
                return 0.5;
            }
        } else {
            draw_run = 0;
        }

        board.make_move(best);
    }
    0.5
}

#[cfg(test)]
mod tests {
    use super::*;

    fn generate(seed: u64) -> (Stats, String) {
        let config = Config {
            games: 2,
            nodes: 400,
            seed,
            random_plies: 8,
        };
        let mut out = Vec::new();
        let stats = run(&config, &mut out, &mut |_| {}).unwrap();
        (stats, String::from_utf8(out).unwrap())
    }

    #[test]
    fn writes_valid_training_lines() {
        let (stats, text) = generate(7);
        assert_eq!(stats.games, 2);
        assert_eq!(stats.white_wins + stats.draws + stats.black_wins, 2);
        assert_eq!(text.lines().count() as u64, stats.positions);
        assert!(stats.positions > 20, "{stats:?}");
        for line in text.lines() {
            let parts: Vec<&str> = line.split(" | ").collect();
            assert_eq!(parts.len(), 3, "{line}");
            let board = Board::from_fen(parts[0]).unwrap();
            assert!(!board.in_check(), "{line}");
            let score: i32 = parts[1].parse().unwrap();
            assert!(score.abs() <= MAX_SCORE, "{line}");
            assert!(["1.0", "0.5", "0.0"].contains(&parts[2]), "{line}");
        }
    }

    #[test]
    fn same_seed_same_games_other_seed_other_games() {
        assert_eq!(generate(3).1, generate(3).1);
        assert_ne!(generate(3).1, generate(4).1);
    }

    #[test]
    fn every_line_of_a_game_carries_its_result() {
        let (_, text) = generate(11);
        let results: std::collections::BTreeSet<&str> = text
            .lines()
            .map(|l| l.rsplit(" | ").next().unwrap())
            .collect();
        // Two games, so at most two different results.
        assert!(results.len() <= 2, "{results:?}");
    }
}
