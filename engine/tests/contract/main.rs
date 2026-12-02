//! Contract tests: crate smoke tests, perft, Zobrist hashing, search and the UCI protocol.

mod perft;
mod search;
mod uci_protocol;
mod zobrist;

use kestrel_engine::{uci, ENGINE_NAME};

#[test]
fn crate_links_and_name() {
    assert_eq!(ENGINE_NAME, "Kestrel");
}

#[test]
fn uci_handshake() {
    let mut out = Vec::new();
    uci::run("uci\nisready\nquit\n".as_bytes(), &mut out).unwrap();
    let text = String::from_utf8(out).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    let pos = |s: &str| lines.iter().position(|l| *l == s).unwrap();
    assert!(pos("id name Kestrel") < pos("uciok"));
    assert!(pos("uciok") < pos("readyok"));
}
