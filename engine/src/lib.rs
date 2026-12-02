//! Kestrel chess engine library.

pub mod bench;
pub mod board;
pub mod clock;
pub mod eval;
pub mod movegen;
pub mod perft;
pub mod search;
pub mod uci;

pub use uci::ENGINE_NAME;
