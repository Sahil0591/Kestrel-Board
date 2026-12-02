//! Position evaluation. The search only sees the [`Evaluator`] trait, so the hand-crafted
//! evaluation (v2, [`hce::Hce`]) can be swapped for NNUE (v3) without touching the search.

pub mod hce;
pub mod nnue;

use crate::board::Board;

pub use hce::Hce;

/// Static evaluation of a position.
pub trait Evaluator: Send {
    /// Score in centipawns from the side to move's point of view (positive is good for the
    /// side to move). Must be deterministic.
    fn evaluate(&self, board: &Board) -> i32;
}
