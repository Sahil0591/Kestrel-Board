//! UCI contract: drives the real `kestrel` binary over stdin and stdout.

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use kestrel_engine::board::Board;

struct Engine {
    child: Child,
    stdin: ChildStdin,
    lines: Receiver<String>,
}

impl Engine {
    fn start() -> Engine {
        let mut child = Command::new(env!("CARGO_BIN_EXE_kestrel"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("kestrel binary starts");
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, lines) = channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        let mut e = Engine {
            child,
            stdin,
            lines,
        };
        // Warm up: the first response also covers process start-up.
        e.send("isready");
        e.wait_for(|l| l == "readyok", Duration::from_secs(10));
        e
    }

    fn send(&mut self, cmd: &str) {
        writeln!(self.stdin, "{cmd}").unwrap();
        self.stdin.flush().unwrap();
    }

    /// Lines up to and including the first one matching `done`. Panics after `timeout`.
    fn wait_for(&mut self, done: impl Fn(&str) -> bool, timeout: Duration) -> Vec<String> {
        let deadline = Instant::now() + timeout;
        let mut seen = Vec::new();
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            match self.lines.recv_timeout(left) {
                Ok(line) => {
                    let finished = done(&line);
                    seen.push(line);
                    if finished {
                        return seen;
                    }
                }
                Err(RecvTimeoutError::Timeout) => panic!("timed out, got {seen:?}"),
                Err(RecvTimeoutError::Disconnected) => panic!("engine exited, got {seen:?}"),
            }
        }
    }

    fn bestmove(&mut self, timeout: Duration) -> (String, Vec<String>) {
        let lines = self.wait_for(|l| l.starts_with("bestmove"), timeout);
        let mv = lines.last().unwrap()["bestmove ".len()..]
            .split_whitespace()
            .next()
            .unwrap()
            .to_string();
        (mv, lines)
    }

    fn quit(mut self) {
        self.send("quit");
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = self.child.try_wait() {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let _ = self.child.kill();
        panic!("engine did not quit");
    }
}

#[test]
fn uci_and_isready() {
    let mut e = Engine::start();
    e.send("uci");
    let lines = e.wait_for(|l| l == "uciok", Duration::from_secs(5));
    assert!(lines.contains(&"id name Kestrel".to_string()));
    assert!(lines.contains(&"id author Sahil".to_string()));
    for option in ["Hash", "Skill Level", "Threads"] {
        assert!(
            lines
                .iter()
                .any(|l| l.starts_with(&format!("option name {option} type spin"))),
            "missing option {option}: {lines:?}"
        );
    }
    e.send("isready");
    e.wait_for(|l| l == "readyok", Duration::from_secs(5));
    e.quit();
}

#[test]
fn go_depth_returns_a_legal_move() {
    let mut e = Engine::start();
    e.send("ucinewgame");
    e.send("setoption name Hash value 8");
    e.send("position startpos moves e2e4");
    e.send("go depth 3");
    let (mv, lines) = e.bestmove(Duration::from_secs(20));
    let mut board = Board::startpos();
    board.make_move(board.parse_uci_move("e2e4").unwrap());
    assert!(board.parse_uci_move(&mv).is_some(), "illegal bestmove {mv}");
    assert!(lines
        .iter()
        .any(|l| l.starts_with("info depth 3 seldepth") && l.contains(" score cp ")));
    let info = lines.iter().find(|l| l.starts_with("info depth")).unwrap();
    for field in [
        " seldepth ",
        " score ",
        " nodes ",
        " nps ",
        " time ",
        " pv ",
    ] {
        assert!(info.contains(field), "missing{field}in {info}");
    }
    e.quit();
}

#[test]
fn go_movetime_200_finishes_in_time() {
    let mut e = Engine::start();
    e.send("position startpos");
    let start = Instant::now();
    e.send("go movetime 200");
    let (mv, _) = e.bestmove(Duration::from_secs(5));
    let elapsed = start.elapsed();
    assert!(elapsed < Duration::from_millis(400), "took {elapsed:?}");
    assert!(Board::startpos().parse_uci_move(&mv).is_some());
    e.quit();
}

#[test]
fn stop_ends_go_infinite_promptly() {
    let mut e = Engine::start();
    e.send("position fen r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1");
    e.send("go infinite");
    std::thread::sleep(Duration::from_millis(300));
    // No bestmove before stop.
    assert!(e.lines.try_iter().all(|l| !l.starts_with("bestmove")));
    let start = Instant::now();
    e.send("stop");
    let (mv, _) = e.bestmove(Duration::from_secs(5));
    assert!(
        start.elapsed() < Duration::from_millis(200),
        "took {:?}",
        start.elapsed()
    );
    assert_ne!(mv, "(none)");
    e.quit();
}

#[test]
fn isready_is_answered_while_searching() {
    let mut e = Engine::start();
    e.send("position startpos");
    e.send("go infinite");
    std::thread::sleep(Duration::from_millis(50));
    e.send("isready");
    e.wait_for(|l| l == "readyok", Duration::from_millis(500));
    e.send("stop");
    e.bestmove(Duration::from_secs(5));
    e.quit();
}

#[test]
fn checkmate_and_stalemate_return_no_move() {
    let mut e = Engine::start();
    // Fool's mate: White is checkmated.
    e.send("position startpos moves f2f3 e7e5 g2g4 d8h4");
    e.send("go depth 3");
    let (mv, lines) = e.bestmove(Duration::from_secs(5));
    assert!(mv == "(none)" || mv == "0000", "{mv}");
    assert!(lines.iter().any(|l| l.contains("score mate 0")));
    // Stalemate: Black to move has no legal moves and is not in check.
    e.send("position fen 7k/5Q2/6K1/8/8/8/8/8 b - - 0 1");
    e.send("go movetime 100");
    let (mv, lines) = e.bestmove(Duration::from_secs(5));
    assert!(mv == "(none)" || mv == "0000", "{mv}");
    assert!(lines.iter().any(|l| l.contains("score cp 0")));
    // The engine keeps working afterwards.
    e.send("isready");
    e.wait_for(|l| l == "readyok", Duration::from_secs(5));
    e.quit();
}

#[test]
fn skill_level_and_nodes_limits() {
    let mut e = Engine::start();
    e.send("setoption name Skill Level value 2");
    e.send("position startpos");
    e.send("go depth 6");
    let (_, lines) = e.bestmove(Duration::from_secs(10));
    let depths: Vec<&String> = lines
        .iter()
        .filter(|l| l.starts_with("info depth"))
        .collect();
    assert!(
        depths.last().unwrap().starts_with("info depth 2 "),
        "{depths:?}"
    );
    e.send("setoption name Skill Level value 8");
    e.send("go nodes 5000");
    let (mv, lines) = e.bestmove(Duration::from_secs(10));
    assert!(Board::startpos().parse_uci_move(&mv).is_some());
    for l in lines.iter().filter(|l| l.starts_with("info depth")) {
        let nodes: u64 = l
            .split_whitespace()
            .skip_while(|t| *t != "nodes")
            .nth(1)
            .unwrap()
            .parse()
            .unwrap();
        assert!(nodes <= 5000, "{l}");
    }
    e.quit();
}

#[test]
fn clock_based_go_returns_quickly() {
    let mut e = Engine::start();
    e.send("position startpos moves e2e4 e7e5");
    let start = Instant::now();
    e.send("go wtime 3000 btime 3000 winc 0 binc 0");
    let (mv, _) = e.bestmove(Duration::from_secs(5));
    assert!(
        start.elapsed() < Duration::from_millis(1100),
        "{:?}",
        start.elapsed()
    );
    assert_ne!(mv, "(none)");
    e.quit();
}
