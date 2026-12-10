//! UCI protocol front end.
//!
//! [`UciEngine`] is a line-oriented state machine that does not touch stdin or threads:
//! [`UciEngine::handle_line`] answers every command and, for `go`, returns [`Control::Go`] so the
//! caller can run [`UciEngine::run_search`]. The native loop [`run`] runs that search on a scoped
//! thread so `stop`, `isready` and `quit` are answered while it searches; the browser worker
//! drives the same engine in time slices instead.

use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use crate::bench;
use crate::board::{Board, START_FEN};
use crate::search::tt::DEFAULT_HASH_MB;
use crate::search::{Limits, SearchResult, Searcher, MAX_SKILL};

/// Engine name reported over UCI.
pub const ENGINE_NAME: &str = "Kestrel";
/// Engine author reported over UCI.
pub const ENGINE_AUTHOR: &str = "Sahil";
/// Largest accepted `Hash` value in MB.
pub const MAX_HASH_MB: usize = 256;

/// The `id` lines sent in response to `uci`.
pub fn id_lines() -> Vec<String> {
    vec![
        format!("id name {ENGINE_NAME}"),
        format!("id author {ENGINE_AUTHOR}"),
    ]
}

/// The `option` lines sent in response to `uci`.
pub fn option_lines() -> Vec<String> {
    vec![
        format!("option name Hash type spin default {DEFAULT_HASH_MB} min 1 max {MAX_HASH_MB}"),
        "option name Threads type spin default 1 min 1 max 1".to_string(),
        format!("option name Skill Level type spin default {MAX_SKILL} min 1 max {MAX_SKILL}"),
    ]
}

/// What the caller must do after [`UciEngine::handle_line`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Control {
    /// Nothing more to do.
    Continue,
    /// A `go` was received: call [`UciEngine::run_search`].
    Go,
    /// `quit` was received.
    Quit,
}

/// UCI state: the current position, the searcher and a pending `go`.
pub struct UciEngine {
    board: Board,
    searcher: Searcher,
    pending: Option<Limits>,
}

impl Default for UciEngine {
    fn default() -> UciEngine {
        UciEngine::new()
    }
}

impl UciEngine {
    /// A fresh engine at the start position with default options.
    pub fn new() -> UciEngine {
        UciEngine {
            board: Board::startpos(),
            searcher: Searcher::new(DEFAULT_HASH_MB),
            pending: None,
        }
    }

    /// The current position.
    pub fn board(&self) -> &Board {
        &self.board
    }

    /// The searcher (for hosts that drive the search themselves).
    pub fn searcher_mut(&mut self) -> &mut Searcher {
        &mut self.searcher
    }

    /// Limits of the `go` waiting to run, if any.
    pub fn pending(&self) -> Option<&Limits> {
        self.pending.as_ref()
    }

    /// Takes the pending `go` limits (the caller runs the search itself).
    pub fn take_pending(&mut self) -> Option<Limits> {
        self.pending.take()
    }

    /// Handles one command line. Output lines go to `out` without trailing newlines.
    pub fn handle_line(&mut self, line: &str, out: &mut dyn FnMut(&str)) -> Control {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        let Some(&cmd) = tokens.first() else {
            return Control::Continue;
        };
        match cmd {
            "uci" => {
                for l in id_lines().iter().chain(option_lines().iter()) {
                    out(l);
                }
                out("uciok");
            }
            "isready" => out("readyok"),
            "ucinewgame" => {
                self.searcher.clear();
                self.board = Board::startpos();
            }
            "setoption" => self.set_option(&tokens[1..], out),
            "position" => {
                if let Err(e) = self.set_position(&tokens[1..]) {
                    out(&format!("info string {e}"));
                }
            }
            "go" => {
                self.pending = Some(parse_go(&tokens[1..]));
                return Control::Go;
            }
            "bench" => {
                let depth = tokens.get(1).and_then(|d| d.parse().ok());
                bench::run(depth, out);
            }
            "d" => out(&format!("info string fen {}", self.board.to_fen())),
            // Not UCI: the static evaluation of the current position, in centipawns from the
            // side to move's view, for checking the network against `training/`.
            "eval" => {
                let board = self.board.clone();
                out(&format!("eval {}", self.searcher.evaluate(&board)));
            }
            "quit" => return Control::Quit,
            // `stop` without a running search, `ponderhit`, `debug` and unknown commands.
            _ => {}
        }
        Control::Continue
    }

    /// Runs the pending `go` (if any): prints an `info` line per completed iteration and returns
    /// the final `bestmove` line. The caller prints it, after waiting for `stop` when the search
    /// was `go infinite` (UCI forbids an early `bestmove` there).
    pub fn run_search(&mut self, stop: &AtomicBool, out: &mut dyn FnMut(&str)) -> String {
        let limits = self.pending.take().unwrap_or_default();
        let result = self
            .searcher
            .search(&self.board, &limits, stop, &mut |info| out(&info.to_uci()));
        bestmove_line(&self.board, &result, out)
    }

    fn set_option(&mut self, args: &[&str], out: &mut dyn FnMut(&str)) {
        let name_at = args.iter().position(|t| t.eq_ignore_ascii_case("name"));
        let value_at = args.iter().position(|t| t.eq_ignore_ascii_case("value"));
        let Some(n) = name_at else { return };
        let name_end = value_at.unwrap_or(args.len());
        let name = args[n + 1..name_end.max(n + 1)]
            .join(" ")
            .to_ascii_lowercase();
        let value = value_at
            .map(|v| args[v + 1..].join(" "))
            .unwrap_or_default();
        match name.as_str() {
            "hash" => match value.parse::<usize>() {
                Ok(mb) => self.searcher.resize_hash(mb.clamp(1, MAX_HASH_MB)),
                Err(_) => out("info string Hash needs a number of MB"),
            },
            "skill level" => match value.parse::<u8>() {
                Ok(level) => self.searcher.set_skill(level),
                Err(_) => out("info string Skill Level needs a number from 1 to 8"),
            },
            "threads" => {}
            _ => out(&format!("info string unknown option {name}")),
        }
    }

    fn set_position(&mut self, args: &[&str]) -> Result<(), String> {
        let moves_at = args.iter().position(|&t| t == "moves");
        let setup = &args[..moves_at.unwrap_or(args.len())];
        let mut board = match setup.first() {
            Some(&"startpos") => Board::startpos(),
            Some(&"fen") => {
                Board::from_fen(&setup[1..].join(" ")).map_err(|e| format!("bad fen: {e:?}"))?
            }
            _ => Board::from_fen(START_FEN).map_err(|e| format!("{e:?}"))?,
        };
        if let Some(m) = moves_at {
            for uci in &args[m + 1..] {
                let mv = board
                    .parse_uci_move(uci)
                    .ok_or_else(|| format!("illegal move {uci}"))?;
                board.make_move(mv);
            }
        }
        self.board = board;
        Ok(())
    }
}

/// Parses the arguments of `go`.
pub fn parse_go(args: &[&str]) -> Limits {
    let mut limits = Limits::default();
    let mut i = 0;
    let num = |i: usize| args.get(i + 1).and_then(|v| v.parse::<i64>().ok());
    while i < args.len() {
        let value = num(i);
        let as_u64 = value.map(|v| v.max(0) as u64);
        let mut consumed = 2;
        match args[i] {
            "depth" => limits.depth = value.map(|v| v.clamp(1, 127) as u32),
            "movetime" => limits.movetime = as_u64,
            "wtime" => limits.wtime = as_u64,
            "btime" => limits.btime = as_u64,
            "winc" => limits.winc = as_u64,
            "binc" => limits.binc = as_u64,
            "movestogo" => limits.movestogo = value.map(|v| v.max(1) as u32),
            "nodes" => limits.nodes = as_u64,
            "infinite" => {
                limits.infinite = true;
                consumed = 1;
            }
            _ => consumed = 1,
        }
        i += consumed;
    }
    if limits.is_unbounded() {
        limits.infinite = true;
    }
    limits
}

/// Prints the final `info` line for a position without moves and returns the `bestmove` line.
fn bestmove_line(board: &Board, result: &SearchResult, out: &mut dyn FnMut(&str)) -> String {
    match result.best_move {
        Some(mv) => format!("bestmove {}", mv.to_uci()),
        None => {
            if board.in_check() {
                out("info depth 0 score mate 0");
            } else {
                out("info depth 0 score cp 0");
            }
            "bestmove (none)".to_string()
        }
    }
}

/// Native UCI loop over `input` and `output`. Searches run on a scoped thread so `stop`,
/// `isready` and `quit` are answered while searching. Returns on `quit` or end of input (a
/// running search is stopped first).
pub fn run(input: impl BufRead, output: impl Write + Send) -> std::io::Result<()> {
    let out = Mutex::new(output);
    let print = |line: &str| {
        if let Ok(mut w) = out.lock() {
            let _ = writeln!(w, "{line}");
            let _ = w.flush();
        }
    };
    let engine = Mutex::new(UciEngine::new());
    let stop = AtomicBool::new(false);

    std::thread::scope(|scope| -> std::io::Result<()> {
        let mut search: Option<std::thread::ScopedJoinHandle<'_, ()>> = None;
        let finish = |search: &mut Option<std::thread::ScopedJoinHandle<'_, ()>>| {
            if let Some(handle) = search.take() {
                stop.store(true, Ordering::SeqCst);
                let _ = handle.join();
            }
        };
        for line in input.lines() {
            let line = line?;
            let cmd = line.split_whitespace().next().unwrap_or("");
            let running = search.as_ref().is_some_and(|h| !h.is_finished());
            match cmd {
                "stop" => {
                    finish(&mut search);
                    continue;
                }
                "isready" if running => {
                    print("readyok");
                    continue;
                }
                _ => {}
            }
            // Any other command ends a running search first.
            finish(&mut search);
            let control = engine
                .lock()
                .map(|mut e| e.handle_line(&line, &mut |l| print(l)))
                .unwrap_or(Control::Quit);
            match control {
                Control::Continue => {}
                Control::Quit => break,
                Control::Go => {
                    stop.store(false, Ordering::SeqCst);
                    let (engine, stop, print) = (&engine, &stop, &print);
                    search = Some(scope.spawn(move || {
                        let Ok(mut e) = engine.lock() else { return };
                        let infinite = e.pending().is_some_and(|l| l.infinite);
                        let best = e.run_search(stop, &mut |l| print(l));
                        drop(e);
                        if infinite {
                            while !stop.load(Ordering::SeqCst) {
                                std::thread::sleep(std::time::Duration::from_millis(1));
                            }
                        }
                        print(&best);
                    }));
                }
            }
        }
        finish(&mut search);
        Ok(())
    })?;
    out.into_inner().map(|mut w| w.flush()).unwrap_or(Ok(()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines(engine: &mut UciEngine, cmd: &str) -> (Control, Vec<String>) {
        let mut v = Vec::new();
        let c = engine.handle_line(cmd, &mut |l| v.push(l.to_string()));
        (c, v)
    }

    #[test]
    fn id_lines_content() {
        assert_eq!(id_lines()[0], "id name Kestrel");
        assert_eq!(id_lines()[1], "id author Sahil");
    }

    #[test]
    fn parses_go() {
        let l = parse_go(&["wtime", "1000", "btime", "900", "winc", "10", "binc", "5"]);
        assert_eq!(
            (l.wtime, l.btime, l.winc, l.binc),
            (Some(1000), Some(900), Some(10), Some(5))
        );
        assert!(!l.infinite);
        assert!(parse_go(&[]).infinite);
        assert!(parse_go(&["infinite"]).infinite);
        assert_eq!(parse_go(&["depth", "5"]).depth, Some(5));
        assert_eq!(parse_go(&["nodes", "1000"]).nodes, Some(1000));
        assert_eq!(parse_go(&["movetime", "200"]).movetime, Some(200));
    }

    #[test]
    fn options_and_positions() {
        let mut e = UciEngine::new();
        lines(&mut e, "setoption name Skill Level value 3");
        assert_eq!(e.searcher_mut().skill(), 3);
        lines(&mut e, "setoption name Hash value 2");
        lines(&mut e, "position startpos moves e2e4 e7e5");
        assert_eq!(
            e.board().to_fen(),
            "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2"
        );
        lines(&mut e, "position fen 8/8/8/8/8/8/k7/7K w - - 0 1");
        assert_eq!(e.board().to_fen(), "8/8/8/8/8/8/k7/7K w - - 0 1");
        let (_, out) = lines(&mut e, "position startpos moves e2e5");
        assert!(out[0].contains("illegal move"));
    }

    #[test]
    fn go_runs_a_search() {
        let mut e = UciEngine::new();
        assert_eq!(lines(&mut e, "go depth 2").0, Control::Go);
        let stop = AtomicBool::new(false);
        let mut info = Vec::new();
        let best = e.run_search(&stop, &mut |l| info.push(l.to_string()));
        assert!(best.starts_with("bestmove "));
        assert_eq!(info.len(), 2);
        assert!(info[1].starts_with("info depth 2 seldepth"));
    }
}
