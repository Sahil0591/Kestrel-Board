//! A UCI session for hosts without threads (the browser's Web Worker).
//!
//! [`Session::command`] handles one UCI line. A `go` does not search right away: the host then
//! calls [`Session::step`] repeatedly, each call searching for at most a short time slice, and
//! handles incoming lines (such as `stop`) between calls. Iterative deepening runs one iteration
//! per step where it can; an iteration cut off by the slice is retried in the next step with a
//! longer slice, and the transposition table keeps the work already done. `stop` prints the
//! `bestmove` immediately. As in [`crate::search::Searcher::search`], a root move that the
//! last cut-off iteration proved better than the previous best is played instead of it.

use std::sync::atomic::AtomicBool;

use crate::board::Move;
use crate::clock::now_ms;
use crate::search::time::TimeManager;
use crate::search::{choose_after_abort, IterationResult, Limits, SearchInfo, MAX_PLY};
use crate::uci::{Control, UciEngine};

/// Shortest time slice per step, in milliseconds.
pub const MIN_SLICE_MS: f64 = 30.0;
/// Longest time slice per step, in milliseconds (bounds the delay before `stop` is seen).
pub const MAX_SLICE_MS: f64 = 240.0;

struct Running {
    limits: Limits,
    start: f64,
    /// Hard deadline and the stop rule after each completed iteration, as in `search`.
    time: TimeManager,
    hard: Option<f64>,
    depth: u32,
    max_depth: u32,
    slice: f64,
    best: Option<IterationResult>,
    /// First root move and proven better move of the last cut-off iteration (`None` after an
    /// iteration completes).
    cut_off: Option<(Option<Move>, Option<Move>)>,
    /// All iterations are done; a `go infinite` waits here for `stop`.
    finished: bool,
}

/// UCI state plus the search in progress.
pub struct Session {
    engine: UciEngine,
    running: Option<Running>,
    never_stop: AtomicBool,
    min_slice: f64,
}

impl Default for Session {
    fn default() -> Session {
        Session::new()
    }
}

impl Session {
    /// A new session at the start position.
    pub fn new() -> Session {
        Session {
            engine: UciEngine::new(),
            running: None,
            never_stop: AtomicBool::new(false),
            min_slice: MIN_SLICE_MS,
        }
    }

    /// True while a `go` is running (the host must keep calling [`Session::step`]), or a
    /// finished `go infinite` waits for `stop`.
    pub fn is_searching(&self) -> bool {
        self.running.is_some()
    }

    /// True if [`Session::step`] has work to do.
    pub fn wants_step(&self) -> bool {
        self.running.as_ref().is_some_and(|r| !r.finished)
    }

    /// Handles one UCI line. Returns `false` after `quit`.
    pub fn command(&mut self, line: &str, out: &mut dyn FnMut(&str)) -> bool {
        let cmd = line.split_whitespace().next().unwrap_or("");
        if self.running.is_some() {
            match cmd {
                "isready" => {
                    out("readyok");
                    return true;
                }
                "stop" => {
                    self.finish(out);
                    return true;
                }
                // Anything else ends the running search first.
                _ => self.finish(out),
            }
        }
        match self.engine.handle_line(line, out) {
            Control::Continue => true,
            Control::Quit => false,
            Control::Go => {
                self.start_search(out);
                true
            }
        }
    }

    fn start_search(&mut self, out: &mut dyn FnMut(&str)) {
        let limits = self.engine.take_pending().unwrap_or_default();
        let board = self.engine.board().clone();
        if board.legal_moves().is_empty() {
            out(if board.in_check() {
                "info depth 0 score mate 0"
            } else {
                "info depth 0 score cp 0"
            });
            out("bestmove (none)");
            return;
        }
        let start = now_ms();
        let time = TimeManager::new(&limits, board.side_to_move(), start);
        let searcher = self.engine.searcher_mut();
        searcher.reset_nodes();
        searcher.set_node_limit(limits.nodes);
        let mut max_depth = limits.depth.unwrap_or((MAX_PLY - 1) as u32);
        if let Some(cap) = searcher.skill_depth_cap() {
            max_depth = max_depth.min(cap);
        }
        self.running = Some(Running {
            hard: time.hard_deadline(),
            time,
            limits,
            start,
            depth: 1,
            max_depth: max_depth.clamp(1, (MAX_PLY - 1) as u32),
            slice: self.min_slice,
            best: None,
            cut_off: None,
            finished: false,
        });
    }

    /// Searches for at most about one time slice. Returns `true` if more steps are needed.
    pub fn step(&mut self, out: &mut dyn FnMut(&str)) -> bool {
        let Some(run) = self.running.as_mut() else {
            return false;
        };
        if run.finished {
            return false;
        }
        let slice_end = now_ms() + run.slice;
        let deadline = run.hard.map_or(slice_end, |h| h.min(slice_end));
        let board = self.engine.board().clone();
        let result =
            self.engine
                .searcher_mut()
                .iterate(&board, run.depth, Some(deadline), &self.never_stop);
        let run = self.running.as_mut().expect("still running");
        let now = now_ms();
        let nodes_done = run
            .limits
            .nodes
            .is_some_and(|l| self.engine.searcher_mut().nodes() >= l);
        let mut done = false;
        match result {
            Some(it) => {
                out(&SearchInfo {
                    iteration: it.clone(),
                    time_ms: (now - run.start).max(0.0) as u64,
                }
                .to_uci());
                // Only completed iterations reach the time manager: a depth retried after a
                // slice cut-off is not a new iteration for the stability count.
                let more = run.time.iteration_done(it.best_move, it.score, now);
                run.best = Some(it);
                run.cut_off = None;
                run.depth += 1;
                run.slice = self.min_slice;
                done = run.depth > run.max_depth || !more;
            }
            None => {
                let searcher = self.engine.searcher_mut();
                run.cut_off = Some((searcher.root_first(), searcher.proven_best()));
                if run.hard.is_some_and(|h| now >= h) || nodes_done {
                    done = true;
                } else {
                    // Cut off by the slice: retry this depth with more time.
                    run.slice = (run.slice * 2.0).min(MAX_SLICE_MS.max(self.min_slice));
                }
            }
        }
        if done {
            if run.limits.infinite {
                run.finished = true;
            } else {
                self.finish(out);
            }
            return false;
        }
        true
    }

    /// Ends the running search and prints its `bestmove`.
    fn finish(&mut self, out: &mut dyn FnMut(&str)) {
        let Some(run) = self.running.take() else {
            return;
        };
        let completed = run.best.map(|b| b.best_move);
        let mv: Option<Move> = match run.cut_off {
            Some((first, proven)) => choose_after_abort(completed, first, proven),
            None => completed,
        }
        .or_else(|| self.engine.searcher_mut().partial_best())
        .or_else(|| self.engine.board().legal_moves().iter().next().copied());
        match mv {
            Some(m) => out(&format!("bestmove {}", m.to_uci())),
            None => out("bestmove (none)"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(session: &mut Session, lines: &[&str]) -> Vec<String> {
        let mut out = Vec::new();
        for l in lines {
            session.command(l, &mut |s| out.push(s.to_string()));
        }
        out
    }

    fn drive(session: &mut Session, out: &mut Vec<String>) {
        let mut guard = 0;
        while session.step(&mut |s| out.push(s.to_string())) {
            guard += 1;
            assert!(guard < 100_000, "search never finished");
        }
    }

    #[test]
    fn go_depth_prints_infos_and_bestmove() {
        let mut s = Session::new();
        let mut out = run(
            &mut s,
            &["uci", "position startpos moves e2e4", "go depth 4"],
        );
        assert!(out.contains(&"uciok".to_string()));
        assert!(s.wants_step());
        drive(&mut s, &mut out);
        let infos = out.iter().filter(|l| l.starts_with("info depth")).count();
        assert_eq!(infos, 4);
        assert!(out.last().unwrap().starts_with("bestmove "));
        assert!(!s.is_searching());
    }

    #[test]
    fn sliced_search_matches_the_plain_search() {
        // Same moves and node counts as the threaded UCI path for a fixed depth.
        let mut s = Session::new();
        // One slice per iteration, so nothing is cut off and retried.
        s.min_slice = 1e9;
        let mut out = run(&mut s, &["position startpos", "go depth 6"]);
        drive(&mut s, &mut out);
        let mut e = UciEngine::new();
        e.handle_line("position startpos", &mut |_| {});
        e.handle_line("go depth 6", &mut |_| {});
        let mut plain = Vec::new();
        let best = e.run_search(&AtomicBool::new(false), &mut |l| plain.push(l.to_string()));
        assert_eq!(out.last().unwrap(), &best);
    }

    #[test]
    fn infinite_waits_for_stop() {
        let mut s = Session::new();
        let mut out = run(&mut s, &["position startpos", "go infinite"]);
        for _ in 0..3 {
            s.step(&mut |l| out.push(l.to_string()));
        }
        assert!(out.iter().all(|l| !l.starts_with("bestmove")));
        assert!(s.is_searching());
        s.command("isready", &mut |l| out.push(l.to_string()));
        assert_eq!(out.last().unwrap(), "readyok");
        s.command("stop", &mut |l| out.push(l.to_string()));
        assert!(out.last().unwrap().starts_with("bestmove "));
        assert!(!s.is_searching());
    }

    #[test]
    fn infinite_on_a_mate_still_waits_for_stop() {
        let mut s = Session::new();
        let mut out = run(
            &mut s,
            &[
                "position fen 6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1",
                "go infinite depth 3",
            ],
        );
        drive(&mut s, &mut out);
        assert!(s.is_searching() && !s.wants_step());
        assert!(out.iter().all(|l| !l.starts_with("bestmove")));
        s.command("stop", &mut |l| out.push(l.to_string()));
        assert_eq!(out.last().unwrap(), "bestmove a1a8");
    }

    #[test]
    fn movetime_and_no_moves() {
        let mut s = Session::new();
        let start = now_ms();
        let mut out = run(&mut s, &["position startpos", "go movetime 150"]);
        drive(&mut s, &mut out);
        assert!(now_ms() - start < 400.0);
        assert!(out.last().unwrap().starts_with("bestmove "));
        let out = run(
            &mut s,
            &["position startpos moves f2f3 e7e5 g2g4 d8h4", "go depth 2"],
        );
        assert_eq!(out, ["info depth 0 score mate 0", "bestmove (none)"]);
        assert!(!s.is_searching());
    }

    #[test]
    fn a_new_position_ends_the_running_search() {
        let mut s = Session::new();
        let mut out = run(&mut s, &["position startpos", "go infinite"]);
        s.step(&mut |l| out.push(l.to_string()));
        s.command("position startpos moves d2d4", &mut |l| {
            out.push(l.to_string())
        });
        assert!(out.last().unwrap().starts_with("bestmove "));
        assert!(!s.is_searching());
        assert!(!s.command("quit", &mut |_| {}));
    }

    #[test]
    fn stop_after_a_cut_off_iteration_plays_the_proven_move() {
        let mut s = Session::new();
        let mut out = run(&mut s, &["position startpos", "go infinite"]);
        s.step(&mut |l| out.push(l.to_string()));
        let board = s.engine.board().clone();
        let e2e4 = board.parse_uci_move("e2e4").unwrap();
        let d2d4 = board.parse_uci_move("d2d4").unwrap();
        let g1f3 = board.parse_uci_move("g1f3").unwrap();
        let run_state = s.running.as_mut().unwrap();
        let mut it = run_state.best.clone().expect("depth 1 completed");
        it.best_move = e2e4;
        run_state.best = Some(it);
        // The cut-off iteration searched the previous best first and proved d2d4 better.
        run_state.cut_off = Some((Some(e2e4), Some(d2d4)));
        s.command("stop", &mut |l| out.push(l.to_string()));
        assert_eq!(out.last().unwrap(), "bestmove d2d4");
        // A proof against another first move is ignored.
        let mut out = run(&mut s, &["position startpos", "go infinite"]);
        s.step(&mut |l| out.push(l.to_string()));
        let run_state = s.running.as_mut().unwrap();
        let mut it = run_state.best.clone().expect("depth 1 completed");
        it.best_move = e2e4;
        run_state.best = Some(it);
        run_state.cut_off = Some((Some(g1f3), Some(d2d4)));
        s.command("stop", &mut |l| out.push(l.to_string()));
        assert_eq!(out.last().unwrap(), "bestmove e2e4");
    }
}
