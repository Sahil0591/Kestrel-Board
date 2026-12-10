//! Position evaluation. The search only sees the [`Evaluator`] trait, so the hand-crafted
//! evaluation (v2, [`hce::Hce`]) and NNUE (v3b, [`nnue::Nnue`]) are interchangeable.

pub mod hce;
pub mod nnue;
pub mod simd;

use crate::board::{Board, Move};

pub use hce::Hce;
pub use nnue::Nnue;

/// Static evaluation of a position.
///
/// The search tells the evaluator about every move it makes and unmakes, so an incremental
/// evaluator (NNUE) can follow the position. A search starts with [`Evaluator::reset`] on the
/// root position; after that, [`Evaluator::evaluate`] is only called for the position reached
/// by the moves reported since.
pub trait Evaluator: Send {
    /// Score in centipawns from the side to move's point of view (positive is good for the
    /// side to move). Must be deterministic.
    fn evaluate(&mut self, board: &Board) -> i32;

    /// Starts following `board`, forgetting earlier moves.
    fn reset(&mut self, _board: &Board) {}

    /// Called just before `mv` is made on `board`.
    fn make_move(&mut self, _board: &Board, _mv: Move) {}

    /// Called just after a move or a null move is unmade.
    fn unmake_move(&mut self) {}

    /// Called just before a null move is made.
    fn make_null_move(&mut self) {}
}
