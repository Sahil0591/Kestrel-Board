//! Kestrel chess engine library.

pub mod bench;
pub mod board;
pub mod clock;
pub mod datagen;
pub mod eval;
pub mod movegen;
pub mod perft;
pub mod search;
pub mod session;
pub mod uci;
#[cfg(target_arch = "wasm32")]
pub mod wasm;

pub use uci::ENGINE_NAME;
