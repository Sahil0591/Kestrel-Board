//! Search: iterative deepening over a negamax alpha-beta (PVS) search with quiescence, a
//! transposition table, killer and history move ordering, check extensions, null-move pruning
//! and late move reductions.
//!
//! The search is synchronous and single-threaded so it also runs in the browser
//! (`wasm32-unknown-unknown`). It polls a stop flag and the clock every 2048 nodes. Two entry
//! points share the same code: [`Searcher::search`] runs a whole `go` command, and
//! [`Searcher::iterate`] runs a single iteration at a given depth, so a host without threads can
//! drive iterative deepening in time slices and stay responsive to `stop`.

pub mod alphabeta;
pub mod ordering;
pub mod qsearch;
pub mod see;
pub mod time;
pub mod tt;

use std::sync::atomic::{AtomicBool, Ordering};

use crate::board::{Board, Color, Move};
use crate::clock::now_ms;
use crate::eval::{Evaluator, Nnue};
use time::TimeManager;
use tt::Tt;

/// Score of being mated right now; a mate in `n` plies scores `MATE - n`.
pub const MATE: i32 = 32_000;
/// Larger than any reachable score.
pub const INF: i32 = 32_001;
/// Maximum search depth in plies.
pub const MAX_PLY: usize = 128;
/// Scores at or above this (in absolute value) are mate scores.
pub const MATE_BOUND: i32 = MATE - MAX_PLY as i32;
/// Strongest `Skill Level`.
pub const MAX_SKILL: u8 = 8;
/// First iteration depth that searches the root with an aspiration window.
pub const ASP_MIN_DEPTH: u32 = 4;
/// Initial half-width of the aspiration window around the previous iteration's score, in cp.
pub const ASP_DELTA: i32 = 25;
/// Once the doubled half-width exceeds this, the re-search uses the full window.
pub const ASP_MAX_DELTA: i32 = 500;
/// Static eval marker of a ply without one (in check, or the root).
pub(crate) const NO_EVAL: i32 = i32::MIN;

/// What the search remembers about one ply of the current path. `negamax` writes the entry of
/// its ply on entry (before any child is searched), so an entry read at `ply - 2` always
/// belongs to an ancestor of the current node, never to another branch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Frame {
    /// Static eval of the node, [`NO_EVAL`] when in check.
    pub(crate) static_eval: i32,
    /// Move excluded from the node at this ply: the TT move while its singular extension
    /// verification search runs (a second `negamax` call at the same ply), [`Move::NULL`]
    /// otherwise. Set and cleared by the node that runs the verification.
    pub(crate) excluded: Move,
}

impl Frame {
    /// An entry without a static eval and without an excluded move.
    pub(crate) const EMPTY: Frame = Frame {
        static_eval: NO_EVAL,
        excluded: Move::NULL,
    };
}

/// The root window of one aspiration attempt: `(alpha, beta)` and the current half-width.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AspirationWindow {
    /// Lower bound: a root score at or below it is a fail low.
    pub alpha: i32,
    /// Upper bound: a root score at or above it is a fail high.
    pub beta: i32,
    /// Half-width used for the next widening.
    pub delta: i32,
}

impl AspirationWindow {
    /// The full window `(-INF, INF)`: every score is exact.
    pub const FULL: AspirationWindow = AspirationWindow {
        alpha: -INF,
        beta: INF,
        delta: INF,
    };

    /// The first window of an iteration at `depth`. Narrow (`prev +- ASP_DELTA`) from
    /// [`ASP_MIN_DEPTH`] on when the previous iteration's score is known and not a mate score,
    /// and when there is no skill noise (noise needs an exact score for every root move);
    /// otherwise the full window.
    pub fn initial(prev_score: Option<i32>, depth: u32, noise: i32) -> AspirationWindow {
        match prev_score {
            Some(s) if depth >= ASP_MIN_DEPTH && noise == 0 && s.abs() < MATE_BOUND => {
                AspirationWindow {
                    alpha: (s - ASP_DELTA).max(-INF),
                    beta: (s + ASP_DELTA).min(INF),
                    delta: ASP_DELTA,
                }
            }
            _ => AspirationWindow::FULL,
        }
    }

    /// True for the full window.
    pub fn is_full(&self) -> bool {
        self.alpha <= -INF && self.beta >= INF
    }

    /// The window for the re-search after the root returned `score`, or `None` when `score` is
    /// exact (strictly inside the window, or any score of the full window). Only the failing
    /// side moves, to `score -+ delta`; then `delta` doubles, and once it exceeds
    /// [`ASP_MAX_DELTA`], or when `score` is a mate score, the full window is used.
    pub fn next(&self, score: i32) -> Option<AspirationWindow> {
        if self.is_full() || (score > self.alpha && score < self.beta) {
            return None;
        }
        let delta = self.delta.saturating_mul(2);
        if delta > ASP_MAX_DELTA || score.abs() >= MATE_BOUND {
            return Some(AspirationWindow::FULL);
        }
        Some(if score <= self.alpha {
            AspirationWindow {
                alpha: (score - self.delta).max(-INF),
                beta: self.beta,
                delta,
            }
        } else {
            AspirationWindow {
                alpha: self.alpha,
                beta: (score + self.delta).min(INF),
                delta,
            }
        })
    }
}

/// Limits of one `go` command. All `None` and `infinite == false` means "search until stopped".
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Limits {
    /// Maximum depth in plies.
    pub depth: Option<u32>,
    /// Exact time to spend, in milliseconds.
    pub movetime: Option<u64>,
    /// White's remaining time in milliseconds.
    pub wtime: Option<u64>,
    /// Black's remaining time in milliseconds.
    pub btime: Option<u64>,
    /// White's increment per move in milliseconds.
    pub winc: Option<u64>,
    /// Black's increment per move in milliseconds.
    pub binc: Option<u64>,
    /// Moves until the next time control.
    pub movestogo: Option<u32>,
    /// Maximum number of nodes.
    pub nodes: Option<u64>,
    /// Search until `stop`.
    pub infinite: bool,
}

impl Limits {
    /// True if nothing limits the search (it runs until stopped).
    pub fn is_unbounded(&self) -> bool {
        self.depth.is_none()
            && self.movetime.is_none()
            && self.wtime.is_none()
            && self.btime.is_none()
            && self.nodes.is_none()
    }

    /// Soft and hard time budgets in milliseconds for `side`: the soft one is the base target
    /// of the [`TimeManager`] (no new iteration starts after it; for a clock-based `go`, after
    /// a share of it scaled by best-move stability), and the search aborts at the hard one.
    /// `None` means no time limit.
    pub fn time_budget(&self, side: Color) -> Option<(f64, f64)> {
        if self.infinite {
            return None;
        }
        if let Some(mt) = self.movetime {
            return Some((mt as f64, mt as f64));
        }
        let (time, inc) = match side {
            Color::White => (self.wtime?, self.winc.unwrap_or(0)),
            Color::Black => (self.btime?, self.binc.unwrap_or(0)),
        };
        let time = time as f64;
        let inc = inc as f64;
        let moves = self.movestogo.map_or(30.0, |m| m.clamp(1, 30) as f64);
        // At most a third of the clock and never closer than 50 ms to zero; on a nearly empty
        // clock, half of what is left.
        let hard = if time > 150.0 {
            (time / 3.0).min(time - 50.0)
        } else {
            (time / 2.0).max(1.0)
        };
        let soft = (time / moves + inc / 2.0).min(hard);
        Some((soft, hard))
    }
}

/// A search score as UCI prints it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UciScore {
    /// Centipawns from the side to move's point of view.
    Cp(i32),
    /// Mate in this many moves (negative: the side to move gets mated).
    Mate(i32),
}

impl UciScore {
    /// Converts an internal score.
    pub fn from_internal(score: i32) -> UciScore {
        if score >= MATE_BOUND {
            UciScore::Mate((MATE - score + 1) / 2)
        } else if score <= -MATE_BOUND {
            UciScore::Mate(-(MATE + score) / 2)
        } else {
            UciScore::Cp(score)
        }
    }
}

impl std::fmt::Display for UciScore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            UciScore::Cp(cp) => write!(f, "cp {cp}"),
            UciScore::Mate(n) => write!(f, "mate {n}"),
        }
    }
}

/// Result of one completed iteration.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IterationResult {
    /// Depth of the iteration.
    pub depth: u32,
    /// Deepest ply reached (quiescence included).
    pub seldepth: u32,
    /// Score of `best_move` from the side to move's point of view (internal units).
    pub score: i32,
    /// The move to play.
    pub best_move: Move,
    /// Principal variation, starting with `best_move`.
    pub pv: Vec<Move>,
    /// Nodes searched since the last [`Searcher::reset_nodes`].
    pub nodes: u64,
}

/// What the search reports after each completed iteration (the UCI `info` line).
#[derive(Clone, Debug)]
pub struct SearchInfo {
    /// The iteration's result.
    pub iteration: IterationResult,
    /// Milliseconds since the search started.
    pub time_ms: u64,
}

impl SearchInfo {
    /// The UCI `info` line.
    pub fn to_uci(&self) -> String {
        let it = &self.iteration;
        let nps = (it.nodes * 1000)
            .checked_div(self.time_ms)
            .unwrap_or(it.nodes * 1000);
        let pv: Vec<String> = it.pv.iter().map(|m| m.to_uci()).collect();
        format!(
            "info depth {} seldepth {} score {} nodes {} nps {} time {} pv {}",
            it.depth,
            it.seldepth,
            UciScore::from_internal(it.score),
            it.nodes,
            nps,
            self.time_ms,
            pv.join(" ")
        )
    }
}

/// Final result of [`Searcher::search`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SearchResult {
    /// The move to play, or `None` when the position has no legal moves.
    pub best_move: Option<Move>,
    /// Score of the last completed iteration (internal units, side to move's view).
    pub score: i32,
    /// Depth of the last completed iteration (0 if none completed).
    pub depth: u32,
    /// Total nodes searched.
    pub nodes: u64,
    /// Principal variation of the last completed iteration.
    pub pv: Vec<Move>,
}

/// The search state that survives between searches: transposition table, killers, history
/// and the evaluator.
pub struct Searcher {
    pub(crate) tt: Tt,
    pub(crate) killers: Vec<[Move; 2]>,
    /// Quiet-move history `[side][from][to]`. Kept across searches (cleared only by
    /// `ucinewgame`): history gravity keeps every entry within `[-HISTORY_MAX, HISTORY_MAX]`,
    /// so it needs no halving, clearing or ageing to stay bounded.
    pub(crate) history: [[[i32; 64]; 64]; 2],
    pub(crate) evaluator: Box<dyn Evaluator>,
    pub(crate) skill: u8,
    // Per-iteration state.
    pub(crate) nodes: u64,
    /// Moves given a singular extension (tests only: the release build does not count them).
    #[cfg(test)]
    pub(crate) singular_extensions: u64,
    pub(crate) seldepth: usize,
    pub(crate) aborted: bool,
    pub(crate) deadline: Option<f64>,
    pub(crate) node_limit: Option<u64>,
    pub(crate) pv_table: Vec<[Move; MAX_PLY]>,
    pub(crate) pv_len: [usize; MAX_PLY],
    /// Per-ply search stack, indexed by ply (on the heap: the wasm32 stack is only 1 MB).
    pub(crate) stack: Vec<Frame>,
    /// Best root move found so far in the running iteration (fallback when aborted).
    pub(crate) root_best: Option<(Move, i32)>,
    /// First root move searched in the running iteration.
    pub(crate) root_first: Option<Move>,
    /// A root move after the first one that the running iteration searched completely and
    /// proved better than every move before it, with its exact score.
    pub(crate) root_proven: Option<(Move, i32)>,
    /// Root position key and best move of the last completed iteration of this search; that
    /// move is searched first by the next iteration.
    pub(crate) prev_best: Option<(u64, Move)>,
    /// Score of the last completed iteration of this search: the centre of the next
    /// iteration's aspiration window.
    pub(crate) prev_score: Option<i32>,
    /// Number of aspiration re-searches (fail low or fail high) since the last
    /// [`Searcher::reset_nodes`].
    pub(crate) researches: u64,
    /// Root window of the last attempt of the last completed iteration.
    pub(crate) last_window: AspirationWindow,
    /// Depth of the running root search (set by `search_root`): bounds the plies at which
    /// singular extensions are tried, against extension explosions.
    pub(crate) root_depth: i32,
}

impl Default for Searcher {
    fn default() -> Searcher {
        Searcher::new(tt::DEFAULT_HASH_MB)
    }
}

impl Searcher {
    /// A searcher with a `hash_mb` MB transposition table and the NNUE evaluation.
    pub fn new(hash_mb: usize) -> Searcher {
        Searcher::with_evaluator(hash_mb, Box::new(Nnue::new()))
    }

    /// A searcher with a custom evaluator.
    pub fn with_evaluator(hash_mb: usize, evaluator: Box<dyn Evaluator>) -> Searcher {
        Searcher {
            tt: Tt::new(hash_mb),
            killers: vec![[Move::NULL; 2]; MAX_PLY + 1],
            history: [[[0; 64]; 64]; 2],
            evaluator,
            skill: MAX_SKILL,
            nodes: 0,
            #[cfg(test)]
            singular_extensions: 0,
            seldepth: 0,
            aborted: false,
            deadline: None,
            node_limit: None,
            pv_table: vec![[Move::NULL; MAX_PLY]; MAX_PLY + 1],
            pv_len: [0; MAX_PLY],
            stack: vec![Frame::EMPTY; MAX_PLY + 4],
            root_best: None,
            root_first: None,
            root_proven: None,
            prev_best: None,
            prev_score: None,
            researches: 0,
            last_window: AspirationWindow::FULL,
            root_depth: 0,
        }
    }

    /// Replaces the transposition table with one of `mb` MB (contents are lost).
    pub fn resize_hash(&mut self, mb: usize) {
        self.tt = Tt::new(mb);
    }

    /// Forgets everything learned: transposition table, killers and history (`ucinewgame`).
    pub fn clear(&mut self) {
        self.tt.clear();
        self.killers.fill([Move::NULL; 2]);
        self.history = [[[0; 64]; 64]; 2];
    }

    /// Sets the `Skill Level` (1 to 8, clamped).
    pub fn set_skill(&mut self, level: u8) {
        self.skill = level.clamp(1, MAX_SKILL);
    }

    /// The current `Skill Level`.
    pub fn skill(&self) -> u8 {
        self.skill
    }

    /// Depth cap of the current skill level (`None` at full strength).
    pub fn skill_depth_cap(&self) -> Option<u32> {
        (self.skill < MAX_SKILL).then_some(self.skill as u32)
    }

    /// Maximum root-score noise in centipawns for the current skill level (0 from level 5 up).
    pub fn skill_noise(&self) -> i32 {
        if self.skill <= 4 {
            (5 - self.skill as i32) * 40
        } else {
            0
        }
    }

    /// Sets the node counter to zero, forgets the previous iteration's best move and score and
    /// marks the start of a new search in the TT.
    pub fn reset_nodes(&mut self) {
        self.nodes = 0;
        self.prev_best = None;
        self.prev_score = None;
        self.researches = 0;
        self.tt.new_search();
    }

    /// Sets the node limit used by [`Searcher::iterate`] (`None` for no limit).
    pub fn set_node_limit(&mut self, limit: Option<u64>) {
        self.node_limit = limit;
    }

    /// Nodes searched since the last [`Searcher::reset_nodes`].
    pub fn nodes(&self) -> u64 {
        self.nodes
    }

    /// Best root move of the iteration that was running when the search was aborted, if it got
    /// far enough to have one.
    pub fn partial_best(&self) -> Option<Move> {
        self.root_best.map(|(m, _)| m)
    }

    /// First root move searched by the last (possibly aborted) iteration.
    pub fn root_first(&self) -> Option<Move> {
        self.root_first
    }

    /// A root move that the last (possibly aborted) iteration searched completely after the
    /// first move and proved better than it.
    pub fn proven_best(&self) -> Option<Move> {
        self.root_proven.map(|(m, _)| m)
    }

    /// Runs one iteration at `depth` from `board`. Returns `None` if the iteration was aborted
    /// by `stop`, by `deadline_ms` (compared with [`now_ms`]) or by the node limit, or if the
    /// position has no legal moves. TT, killers and history are kept between calls.
    ///
    /// The root is searched with an [`AspirationWindow`] around the previous iteration's score
    /// and re-searched with a wider one until the score lands inside, so the returned score is
    /// always exact. An abort during a re-search returns `None` like any other abort.
    pub fn iterate(
        &mut self,
        board: &Board,
        depth: u32,
        deadline_ms: Option<f64>,
        stop: &AtomicBool,
    ) -> Option<IterationResult> {
        self.aborted = false;
        self.deadline = deadline_ms;
        self.seldepth = 0;
        self.root_best = None;
        self.root_first = None;
        self.root_proven = None;
        let mut b = board.clone();
        self.evaluator.reset(&b);
        let depth = depth.clamp(1, (MAX_PLY - 1) as u32);
        let hash = board.hash();
        let mut lead = self
            .prev_best
            .and_then(|(key, mv)| (key == hash).then_some(mv));
        let mut window = AspirationWindow::initial(self.prev_score, depth, self.skill_noise());
        let (best_move, score) = loop {
            let (mv, score) = self.search_root(
                &mut b,
                depth as i32,
                (window.alpha, window.beta),
                lead,
                stop,
            )?;
            if self.aborted {
                return None;
            }
            match window.next(score) {
                None => {
                    self.last_window = window;
                    break (mv, score);
                }
                Some(next) => {
                    self.researches += 1;
                    // A fail-high move is searched first by the re-search; after a fail low
                    // the move means nothing and the order stays.
                    if score >= window.beta {
                        lead = Some(mv);
                    }
                    window = next;
                }
            }
        };
        let mut pv: Vec<Move> = self.pv_table[0][..self.pv_len[0]].to_vec();
        if pv.first() != Some(&best_move) {
            pv = vec![best_move];
        }
        self.prev_best = Some((hash, best_move));
        self.prev_score = Some(score);
        Some(IterationResult {
            depth,
            seldepth: self.seldepth.max(depth as usize) as u32,
            score,
            best_move,
            pv,
            nodes: self.nodes,
        })
    }

    /// Runs a whole search for one `go` command: iterative deepening until a limit is reached,
    /// `stop` is set, or the maximum depth is done. `reporter` sees every completed iteration.
    /// Always returns a legal move when one exists.
    pub fn search(
        &mut self,
        board: &Board,
        limits: &Limits,
        stop: &AtomicBool,
        reporter: &mut dyn FnMut(&SearchInfo),
    ) -> SearchResult {
        let start = now_ms();
        self.reset_nodes();
        self.node_limit = limits.nodes;
        let legal = board.legal_moves();
        let mut result = SearchResult {
            best_move: None,
            score: 0,
            depth: 0,
            nodes: 0,
            pv: Vec::new(),
        };
        if legal.is_empty() {
            result.score = if board.in_check() { -MATE } else { 0 };
            return result;
        }
        let mut time = TimeManager::new(limits, board.side_to_move(), start);
        let hard = time.hard_deadline();
        let mut max_depth = limits.depth.unwrap_or((MAX_PLY - 1) as u32);
        if let Some(cap) = self.skill_depth_cap() {
            max_depth = max_depth.min(cap);
        }
        let max_depth = max_depth.clamp(1, (MAX_PLY - 1) as u32);

        for depth in 1..=max_depth {
            if stop.load(Ordering::Relaxed) && result.best_move.is_some() {
                break;
            }
            match self.iterate(board, depth, hard, stop) {
                Some(it) => {
                    let elapsed = now_ms() - start;
                    reporter(&SearchInfo {
                        iteration: it.clone(),
                        time_ms: elapsed.max(0.0) as u64,
                    });
                    result.best_move = Some(it.best_move);
                    result.score = it.score;
                    result.depth = it.depth;
                    result.pv = it.pv;
                    if !time.iteration_done(it.best_move, it.score, now_ms()) {
                        break;
                    }
                }
                None => {
                    if result.best_move.is_none() {
                        result.best_move = self.partial_best();
                    } else {
                        // Depth and score stay those of the last completed iteration: the
                        // aborted one has no score for the whole position.
                        let chosen = choose_after_abort(
                            result.best_move,
                            self.root_first,
                            self.proven_best(),
                        );
                        if chosen != result.best_move {
                            result.best_move = chosen;
                            result.pv = self.pv_table[0][..self.pv_len[0]].to_vec();
                            if result.pv.first() != chosen.as_ref() {
                                result.pv = chosen.into_iter().collect();
                            }
                        }
                    }
                    break;
                }
            }
        }
        if result.best_move.is_none() {
            // Stopped before depth 1 finished: any legal move beats none.
            result.best_move = Some(legal[0]);
            result.pv = vec![legal[0]];
        }
        result.nodes = self.nodes;
        result
    }

    /// Static evaluation of `board` from the side to move's view, outside a search.
    pub fn evaluate(&mut self, board: &Board) -> i32 {
        self.evaluator.reset(board);
        self.evaluator.evaluate(board)
    }

    /// Static evaluation of the position the search has reached.
    #[inline]
    pub(crate) fn static_eval(&mut self, board: &Board) -> i32 {
        self.evaluator.evaluate(board)
    }

    /// Makes `mv` on `board`, telling the evaluator first.
    #[inline]
    pub(crate) fn make(&mut self, board: &mut Board, mv: Move) {
        self.evaluator.make_move(board, mv);
        board.make_move(mv);
    }

    /// Unmakes the last move on `board`.
    #[inline]
    pub(crate) fn unmake(&mut self, board: &mut Board) {
        board.unmake_move();
        self.evaluator.unmake_move();
    }

    /// Makes a null move on `board`.
    #[inline]
    pub(crate) fn make_null(&mut self, board: &mut Board) {
        self.evaluator.make_null_move();
        board.make_null_move();
    }

    /// Unmakes a null move on `board`.
    #[inline]
    pub(crate) fn unmake_null(&mut self, board: &mut Board) {
        board.unmake_null_move();
        self.evaluator.unmake_move();
    }

    /// True if the search must stop now. Checks the stop flag and the clock every 2048 nodes and
    /// the node limit always.
    #[inline]
    pub(crate) fn should_stop(&mut self, stop: &AtomicBool) -> bool {
        if !self.aborted {
            let over_nodes = self.node_limit.is_some_and(|l| self.nodes >= l);
            let check_clock = self.nodes & 2047 == 0;
            self.aborted = over_nodes
                || (check_clock
                    && (stop.load(Ordering::Relaxed)
                        || self.deadline.is_some_and(|d| now_ms() >= d)));
        }
        self.aborted
    }
}

/// The move to play when an iteration is aborted after earlier ones completed. `completed` is
/// the best move of the last completed iteration, `first` the first root move the aborted
/// iteration searched and `proven` a later move it searched completely and proved better than
/// the first. The proven move is only trusted when the completed best move was searched first,
/// so it was beaten by a real search at the new depth.
pub fn choose_after_abort(
    completed: Option<Move>,
    first: Option<Move>,
    proven: Option<Move>,
) -> Option<Move> {
    match (completed, proven) {
        (Some(c), Some(p)) if first == Some(c) && p != c => Some(p),
        _ => completed,
    }
}

/// Deterministic noise in `[-range, range]` for a root move, seeded from the position, the skill
/// level and the move (splitmix64), so weak levels make repeatable human-like mistakes.
pub fn skill_offset(hash: u64, level: u8, mv: Move, range: i32) -> i32 {
    if range <= 0 {
        return 0;
    }
    let mut z = hash ^ ((level as u64) << 56) ^ ((mv.raw() as u64) << 20) ^ 0x9E37_79B9_7F4A_7C15;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^= z >> 31;
    (z % (2 * range as u64 + 1)) as i32 - range
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aspiration_window_starts_narrow_only_when_it_can() {
        let w = AspirationWindow::initial(Some(40), ASP_MIN_DEPTH, 0);
        assert_eq!((w.alpha, w.beta, w.delta), (15, 65, ASP_DELTA));
        assert!(!w.is_full());
        // Shallow iterations, no previous score, mate scores and skill noise: full window.
        assert!(AspirationWindow::initial(Some(40), ASP_MIN_DEPTH - 1, 0).is_full());
        assert!(AspirationWindow::initial(None, 10, 0).is_full());
        assert!(AspirationWindow::initial(Some(MATE - 5), 10, 0).is_full());
        assert!(AspirationWindow::initial(Some(-MATE + 8), 10, 0).is_full());
        assert!(AspirationWindow::initial(Some(40), 10, 40).is_full());
    }

    #[test]
    fn aspiration_window_widens_only_the_failing_side() {
        let w = AspirationWindow::initial(Some(0), 6, 0);
        // Inside the window: exact, no re-search.
        assert_eq!(w.next(0), None);
        assert_eq!(w.next(24), None);
        assert_eq!(w.next(-24), None);
        // Fail low at the bound or below it: only alpha moves, delta doubles.
        let low = w.next(-25).unwrap();
        assert_eq!((low.alpha, low.beta, low.delta), (-50, 25, 50));
        let low = w.next(-90).unwrap();
        assert_eq!((low.alpha, low.beta, low.delta), (-115, 25, 50));
        // Fail high: only beta moves.
        let high = w.next(25).unwrap();
        assert_eq!((high.alpha, high.beta, high.delta), (-25, 50, 50));
        let high2 = high.next(70).unwrap();
        assert_eq!((high2.alpha, high2.beta, high2.delta), (-25, 120, 100));
        // The full window never fails.
        assert_eq!(AspirationWindow::FULL.next(-MATE), None);
        assert_eq!(AspirationWindow::FULL.next(MATE - 1), None);
    }

    #[test]
    fn aspiration_window_falls_back_to_full() {
        // Doubling: 25, 50, 100, 200, 400 are used, 800 is over the limit.
        let mut w = AspirationWindow::initial(Some(0), 6, 0);
        let mut deltas = vec![w.delta];
        while !w.is_full() {
            w = w.next(w.beta).unwrap();
            deltas.push(w.delta);
        }
        assert_eq!(deltas, vec![25, 50, 100, 200, 400, INF]);
        // A mate score outside the window goes straight to the full window.
        let w = AspirationWindow::initial(Some(300), 6, 0);
        assert!(w.next(MATE - 3).unwrap().is_full());
        assert!(w.next(-MATE + 4).unwrap().is_full());
    }

    #[test]
    fn completed_iterations_report_exact_scores() {
        let stop = AtomicBool::new(false);
        let mut researched = 0;
        for fen in crate::bench::POSITIONS.iter().take(12) {
            let board = Board::from_fen(fen).unwrap();
            let mut s = Searcher::new(4);
            s.reset_nodes();
            for depth in 1..=7 {
                let Some(it) = s.iterate(&board, depth, None, &stop) else {
                    break; // no legal moves
                };
                let w = s.last_window;
                assert!(
                    w.is_full() || (w.alpha < it.score && it.score < w.beta),
                    "{fen} depth {depth}: {} outside {w:?}",
                    it.score
                );
                if depth < ASP_MIN_DEPTH {
                    assert!(w.is_full() && s.researches == 0);
                }
                assert_eq!(it.pv.first(), Some(&it.best_move));
                assert!(board.legal_moves().contains(it.best_move));
                // The root TT entry holds the exact result of the completed attempt.
                let e = s.tt.probe(board.hash(), 0).unwrap();
                assert_eq!((e.mv, e.score), (it.best_move, it.score));
            }
            researched += s.researches;
        }
        assert!(researched > 0, "no position failed low or high");
    }

    #[test]
    fn skill_noise_keeps_the_full_window() {
        let board = Board::from_fen(crate::bench::POSITIONS[3]).unwrap();
        let stop = AtomicBool::new(false);
        let mut s = Searcher::new(1);
        s.set_skill(4);
        s.reset_nodes();
        for depth in 1..=6 {
            s.iterate(&board, depth, None, &stop).unwrap();
            assert!(s.last_window.is_full());
        }
        assert_eq!(s.researches, 0);
    }

    #[test]
    fn abort_during_a_re_search_keeps_the_last_completed_iteration() {
        let stop = AtomicBool::new(false);
        let limits = |depth, nodes| Limits {
            depth: Some(depth),
            nodes,
            ..Limits::default()
        };
        let mut checked = 0;
        for fen in crate::bench::POSITIONS.iter() {
            let board = Board::from_fen(fen).unwrap();
            let mut its = Vec::new();
            let mut researches = Vec::new();
            let mut s = Searcher::new(1);
            s.search(&board, &limits(8, None), &stop, &mut |i| {
                its.push(i.iteration.clone());
            });
            // Re-run iteration by iteration to see which depths re-searched.
            let mut t = Searcher::new(1);
            t.reset_nodes();
            for d in 1..=its.len() as u32 {
                let before = t.researches;
                t.iterate(&board, d, None, &stop).unwrap();
                researches.push(t.researches > before);
            }
            let Some(k) = (1..its.len()).find(|&k| researches[k]) else {
                continue;
            };
            let (prev, it) = (&its[k - 1], &its[k]);
            // Stop at several points inside the iteration that re-searched.
            for step in 1..8u64 {
                let limit = prev.nodes + (it.nodes - prev.nodes) * step / 8;
                let r = Searcher::new(1).search(
                    &board,
                    &limits(it.depth, Some(limit)),
                    &stop,
                    &mut |_| {},
                );
                assert_eq!((r.depth, r.score), (prev.depth, prev.score), "{fen}");
                let mv = r.best_move.unwrap();
                assert!(board.legal_moves().contains(mv));
                assert_eq!(r.pv.first(), Some(&mv));
            }
            checked += 1;
            if checked == 2 {
                break;
            }
        }
        assert!(checked > 0, "no iteration re-searched");
    }

    #[test]
    fn uci_scores() {
        assert_eq!(UciScore::from_internal(35), UciScore::Cp(35));
        assert_eq!(UciScore::from_internal(MATE - 1), UciScore::Mate(1));
        assert_eq!(UciScore::from_internal(MATE - 3), UciScore::Mate(2));
        assert_eq!(UciScore::from_internal(-MATE + 2), UciScore::Mate(-1));
        assert_eq!(UciScore::from_internal(-MATE), UciScore::Mate(0));
        assert_eq!(UciScore::Mate(-3).to_string(), "mate -3");
    }

    #[test]
    fn time_budget() {
        let l = Limits {
            wtime: Some(60_000),
            winc: Some(1000),
            ..Limits::default()
        };
        let (soft, hard) = l.time_budget(Color::White).unwrap();
        assert_eq!(soft, 2500.0);
        assert_eq!(hard, 20_000.0);
        assert!(l.time_budget(Color::Black).is_none());
        let low = Limits {
            btime: Some(80),
            ..Limits::default()
        };
        let (s, h) = low.time_budget(Color::Black).unwrap();
        assert!(s <= h && h <= 80.0 && h > 0.0);
        let mt = Limits {
            movetime: Some(200),
            ..Limits::default()
        };
        assert_eq!(mt.time_budget(Color::White), Some((200.0, 200.0)));
    }

    #[test]
    fn skill_offsets_are_bounded_and_deterministic() {
        let mv = Move::from_raw(0x1234);
        for h in 0..200u64 {
            let o = skill_offset(h * 0x1234_5678_9ABC, 1, mv, 160);
            assert!((-160..=160).contains(&o));
            assert_eq!(o, skill_offset(h * 0x1234_5678_9ABC, 1, mv, 160));
        }
        assert_eq!(skill_offset(5, 8, mv, 0), 0);
    }

    #[test]
    fn choose_after_abort_trusts_only_a_proof_against_the_previous_best() {
        let a = Move::from_raw(0x0111);
        let b = Move::from_raw(0x0222);
        let c = Move::from_raw(0x0333);
        // The previous best was searched first and another move beat it.
        assert_eq!(choose_after_abort(Some(a), Some(a), Some(b)), Some(b));
        // Nothing proven, or the first move searched was not the previous best.
        assert_eq!(choose_after_abort(Some(a), Some(a), None), Some(a));
        assert_eq!(choose_after_abort(Some(a), Some(c), Some(b)), Some(a));
        assert_eq!(choose_after_abort(Some(a), None, Some(b)), Some(a));
        // No completed iteration: the caller falls back to the partial best itself.
        assert_eq!(choose_after_abort(None, Some(a), Some(b)), None);
    }

    #[test]
    fn previous_best_is_searched_first_without_the_tt_root_entry() {
        // Qxf7+ is a capture, so plain ordering would try it first, but it loses the queen.
        let board =
            Board::from_fen("rnbqkbnr/ppp2ppp/3p4/4p3/4P3/5Q2/PPPP1PPP/RNB1KBNR w KQkq - 0 3")
                .unwrap();
        let stop = AtomicBool::new(false);
        // The hand-crafted evaluation, whose ordering the last assertion relies on.
        let mut s = Searcher::with_evaluator(1, Box::new(crate::eval::Hce));
        s.reset_nodes();
        let mut best = Move::NULL;
        for depth in 1..=4 {
            best = s.iterate(&board, depth, None, &stop).unwrap().best_move;
        }
        assert!(!best.is_capture());
        // The TT root slot is lost (as if overwritten by another position).
        s.tt.clear();
        s.iterate(&board, 5, None, &stop).unwrap();
        assert_eq!(s.root_first(), Some(best));
        // Without the remembered move the capture would come first: the test is not vacuous.
        s.tt.clear();
        s.prev_best = None;
        s.iterate(&board, 5, None, &stop).unwrap();
        assert_ne!(s.root_first(), Some(best));
    }

    #[test]
    fn aborted_iteration_plays_a_move_proven_better() {
        let board = Board::from_fen(crate::bench::POSITIONS[11]).unwrap();
        let stop = AtomicBool::new(false);
        // A full search records each iteration's best move and cumulative node count.
        let mut its = Vec::new();
        Searcher::new(1).search(
            &board,
            &Limits {
                depth: Some(6),
                ..Limits::default()
            },
            &stop,
            &mut |i| {
                its.push((
                    i.iteration.depth,
                    i.iteration.best_move,
                    i.iteration.score,
                    i.iteration.nodes,
                ))
            },
        );
        let w = its
            .windows(2)
            .find(|w| w[0].1 != w[1].1)
            .expect("the best move changes between two iterations");
        let (prev_depth, prev_move, prev_score, prev_nodes) = w[0];
        let (depth, new_move, _, nodes) = w[1];
        let limited = |limit: u64| {
            Searcher::new(1).search(
                &board,
                &Limits {
                    depth: Some(depth),
                    nodes: Some(limit),
                    ..Limits::default()
                },
                &stop,
                &mut |_| {},
            )
        };
        // Stopped on the last node of the iteration: the new move was already proven better.
        let r = limited(nodes - 1);
        assert_eq!(r.best_move, Some(new_move));
        assert_eq!(r.pv.first(), Some(&new_move));
        assert_eq!((r.depth, r.score), (prev_depth, prev_score));
        // Stopped right after the iteration started: the previous best stays.
        let r = limited(prev_nodes + 1);
        assert_eq!(r.best_move, Some(prev_move));
        assert_eq!((r.depth, r.score), (prev_depth, prev_score));
    }
}
