//! Time management: when to stop starting new iterations.
//!
//! [`TimeManager`] is shared by both drivers of iterative deepening ([`super::Searcher::search`]
//! and the browser [`crate::session::Session`]), so native and browser stop at the same points.
//! The hard limit from [`Limits::time_budget`] is the abort deadline and is never moved. After
//! each completed iteration the manager decides whether another one may start:
//!
//! - **Clock-based `go`** (`wtime`/`btime`): the base target (the soft budget) is scaled by
//!   best-move stability ([`STABILITY_FACTORS`]) and by a score drop ([`SCORE_DROP_FACTOR`]),
//!   clamped to the hard limit, and no new iteration starts once
//!   [`NEXT_ITER_FRACTION`] of the scaled target is gone (all of it: a smaller share, half,
//!   lost to the plain soft budget, since an iteration that runs past the target on toward
//!   the hard limit is where the extra time pays).
//! - **Everything else** (`movetime`, `depth`, `nodes`, `infinite`): unchanged, a new
//!   iteration starts until the soft budget (the movetime, if any) is reached.
//!
//! All times are milliseconds as returned by [`crate::clock::now_ms`]; the manager never reads
//! the clock itself, so it can be tested with made-up times.

use super::Limits;
use crate::board::{Color, Move};

/// Share of the scaled target after which no new iteration starts (clock-based `go` only).
pub const NEXT_ITER_FRACTION: f64 = 1.0;
/// Target scale by the number of consecutive completed iterations that kept the best move:
/// index 0 (the best move just changed, or the first iteration) to 4 or more (very stable).
pub const STABILITY_FACTORS: [f64; 5] = [1.4, 1.2, 1.0, 0.9, 0.8];
/// A score at least this many centipawns below the previous iteration's counts as a drop.
pub const SCORE_DROP_CP: i32 = 30;
/// Extra target scale after a score drop.
pub const SCORE_DROP_FACTOR: f64 = 1.2;

/// Time limits of one search and the iteration history the clock-based scaling needs.
#[derive(Clone, Debug)]
pub struct TimeManager {
    /// Start of the search.
    start: f64,
    /// Base target (soft budget) relative to `start`, `None` without a time limit.
    target: Option<f64>,
    /// Hard limit relative to `start`, `None` without a time limit.
    hard: Option<f64>,
    /// Clock-based `go`: the target is scaled and the next-iteration fraction applies.
    adaptive: bool,
    /// Best move of the last completed iteration.
    prev_best: Option<Move>,
    /// Score of the last completed iteration.
    prev_score: Option<i32>,
    /// Consecutive completed iterations, after the first, that kept the best move.
    stable: u32,
    /// Current target scale (1.0 before the first iteration).
    scale: f64,
}

impl TimeManager {
    /// The manager for a search of `limits` by `side`, started at `start_ms`.
    pub fn new(limits: &Limits, side: Color, start_ms: f64) -> TimeManager {
        let budget = limits.time_budget(side);
        TimeManager {
            start: start_ms,
            target: budget.map(|(s, _)| s),
            hard: budget.map(|(_, h)| h),
            adaptive: budget.is_some() && limits.movetime.is_none(),
            prev_best: None,
            prev_score: None,
            stable: 0,
            scale: 1.0,
        }
    }

    /// Absolute hard deadline (the abort time of every iteration), `None` without a limit.
    pub fn hard_deadline(&self) -> Option<f64> {
        self.hard.map(|h| self.start + h)
    }

    /// True for a clock-based `go`, the only kind whose target is scaled.
    pub fn is_adaptive(&self) -> bool {
        self.adaptive
    }

    /// The current target relative to the start: the base target times the current scale for
    /// a clock-based `go`, never above the hard limit; the plain soft budget otherwise.
    pub fn target(&self) -> Option<f64> {
        let target = self.target?;
        if !self.adaptive {
            return Some(target);
        }
        let scaled = target * self.scale;
        Some(self.hard.map_or(scaled, |h| scaled.min(h)))
    }

    /// Records a completed iteration (its best move and score) and returns `true` if another
    /// iteration may start at `now_ms`. A depth retried after a cut-off is not a completed
    /// iteration and must not be recorded.
    pub fn iteration_done(&mut self, best_move: Move, score: i32, now_ms: f64) -> bool {
        if self.prev_best == Some(best_move) {
            self.stable += 1;
        } else {
            self.stable = 0;
        }
        let drop = self
            .prev_score
            .is_some_and(|prev| score <= prev.saturating_sub(SCORE_DROP_CP));
        self.prev_best = Some(best_move);
        self.prev_score = Some(score);
        self.scale = stability_factor(self.stable) * if drop { SCORE_DROP_FACTOR } else { 1.0 };
        self.may_start_iteration(now_ms)
    }

    /// True if a new iteration may start at `now_ms`: before the target for most searches,
    /// before [`NEXT_ITER_FRACTION`] of the scaled target for a clock-based `go`.
    pub fn may_start_iteration(&self, now_ms: f64) -> bool {
        let Some(target) = self.target() else {
            return true;
        };
        let elapsed = now_ms - self.start;
        if self.adaptive {
            elapsed < NEXT_ITER_FRACTION * target
        } else {
            elapsed < target
        }
    }
}

/// Target scale for `stable` consecutive completed iterations with the same best move.
pub fn stability_factor(stable: u32) -> f64 {
    let i = (stable as usize).min(STABILITY_FACTORS.len() - 1);
    STABILITY_FACTORS[i]
}

// A factor table that is not decreasing would spend more time on a settled move.
const _: () = {
    let mut i = 1;
    while i < STABILITY_FACTORS.len() {
        assert!(STABILITY_FACTORS[i] < STABILITY_FACTORS[i - 1]);
        i += 1;
    }
};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::board::Board;

    fn moves() -> (Move, Move) {
        let b = Board::startpos();
        (
            b.parse_uci_move("e2e4").unwrap(),
            b.parse_uci_move("d2d4").unwrap(),
        )
    }

    fn clock(wtime: u64, winc: u64) -> Limits {
        Limits {
            wtime: Some(wtime),
            winc: Some(winc),
            ..Limits::default()
        }
    }

    #[test]
    fn base_target_and_hard_limit_come_from_the_clock() {
        let tm = TimeManager::new(&clock(60_000, 1000), Color::White, 1000.0);
        assert!(tm.is_adaptive());
        // 60000 / 30 + 1000 / 2 and a third of the clock.
        assert_eq!(tm.target(), Some(2500.0));
        assert_eq!(tm.hard_deadline(), Some(21_000.0));
        let mtg = Limits {
            movestogo: Some(10),
            ..clock(60_000, 0)
        };
        assert_eq!(
            TimeManager::new(&mtg, Color::White, 0.0).target(),
            Some(6000.0)
        );
        // Never within 50 ms of the clock.
        let low = TimeManager::new(&clock(160, 0), Color::White, 0.0);
        assert!(low.hard_deadline().unwrap() <= 110.0);
        // The other side's clock is missing: no limit.
        let black = TimeManager::new(&clock(60_000, 0), Color::Black, 0.0);
        assert_eq!(black.hard_deadline(), None);
        assert!(black.may_start_iteration(1e12));
    }

    #[test]
    fn stability_and_score_drop_scale_the_target() {
        let (e4, d4) = moves();
        let mut tm = TimeManager::new(&clock(60_000, 1000), Color::White, 0.0);
        let base = 2500.0;
        tm.iteration_done(e4, 20, 0.0);
        assert_eq!(tm.target(), Some(base * 1.4));
        let expected = [1.2, 1.0, 0.9, 0.8, 0.8, 0.8];
        for f in expected {
            tm.iteration_done(e4, 20, 0.0);
            assert_eq!(tm.target(), Some(base * f));
        }
        // A new best move resets the stability.
        tm.iteration_done(d4, 20, 0.0);
        assert_eq!(tm.target(), Some(base * 1.4));
        tm.iteration_done(d4, 20, 0.0);
        assert_eq!(tm.target(), Some(base * 1.2));
        // A drop of 30 cp or more adds 20 percent; a smaller one does not.
        tm.iteration_done(d4, -10, 0.0);
        assert_eq!(tm.target(), Some(base * 1.0 * SCORE_DROP_FACTOR));
        tm.iteration_done(d4, -39, 0.0);
        assert_eq!(tm.target(), Some(base * 0.9));
    }

    #[test]
    fn stable_moves_stop_earlier_than_changing_ones() {
        let (e4, d4) = moves();
        let limits = clock(60_000, 1000);
        // Base target 2500 ms: a stable move (x0.8) stops before a changing one (x1.4).
        let cut = |scale: f64| NEXT_ITER_FRACTION * scale * 2500.0;
        let mut stable = TimeManager::new(&limits, Color::White, 0.0);
        let mut changing = TimeManager::new(&limits, Color::White, 0.0);
        for i in 0..5 {
            stable.iteration_done(e4, 0, 0.0);
            changing.iteration_done(if i % 2 == 0 { e4 } else { d4 }, 0, 0.0);
        }
        assert!(!stable.may_start_iteration(cut(0.8)));
        assert!(changing.may_start_iteration(cut(0.8)));
        assert!(!changing.may_start_iteration(cut(1.4)));
    }

    #[test]
    fn no_iteration_starts_after_the_fraction_of_the_scaled_target() {
        let (e4, _) = moves();
        let cut = |scale: f64| NEXT_ITER_FRACTION * scale * 2500.0;
        let mut tm = TimeManager::new(&clock(60_000, 1000), Color::White, 500.0);
        // First iteration: target 1.4 x 2500 = 3500.
        assert!(tm.iteration_done(e4, 0, 500.0 + cut(1.4) - 1.0));
        let mut tm2 = TimeManager::new(&clock(60_000, 1000), Color::White, 500.0);
        assert!(!tm2.iteration_done(e4, 0, 500.0 + cut(1.4)));
        // Later the stable move shrinks the target to 1.2 x 2500.
        assert!(!tm.iteration_done(e4, 0, 500.0 + cut(1.2)));
    }

    #[test]
    fn scaled_target_never_exceeds_the_hard_limit() {
        let (e4, d4) = moves();
        // movestogo 1: the base target (whole clock) is above the hard limit already.
        let limits = Limits {
            movestogo: Some(1),
            ..clock(9000, 0)
        };
        let mut tm = TimeManager::new(&limits, Color::White, 0.0);
        let hard = tm.hard_deadline().unwrap();
        assert_eq!(hard, 3000.0);
        for (i, score) in [0, -100, -200, -300, -400].into_iter().enumerate() {
            tm.iteration_done(if i % 2 == 0 { e4 } else { d4 }, score, 0.0);
            assert!(tm.target().unwrap() <= hard);
        }
        assert_eq!(tm.target(), Some(hard));
        assert!(!tm.may_start_iteration(hard * NEXT_ITER_FRACTION));
    }

    #[test]
    fn movetime_depth_nodes_and_infinite_are_unaffected() {
        let (e4, d4) = moves();
        let mt = Limits {
            movetime: Some(200),
            ..Limits::default()
        };
        let mut tm = TimeManager::new(&mt, Color::White, 0.0);
        assert!(!tm.is_adaptive());
        assert_eq!(tm.hard_deadline(), Some(200.0));
        // Unstable moves and score drops change nothing: iterations start until 200 ms.
        assert!(tm.iteration_done(e4, 0, 199.0));
        assert!(tm.iteration_done(d4, -500, 199.0));
        assert_eq!(tm.target(), Some(200.0));
        assert!(!tm.iteration_done(e4, -900, 200.0));
        // movetime wins over a clock given with it.
        let both = Limits {
            movetime: Some(200),
            ..clock(60_000, 0)
        };
        assert!(!TimeManager::new(&both, Color::White, 0.0).is_adaptive());
        let others = [
            Limits {
                depth: Some(5),
                ..Limits::default()
            },
            Limits {
                nodes: Some(1000),
                ..Limits::default()
            },
            Limits {
                infinite: true,
                ..clock(60_000, 0)
            },
            Limits::default(),
        ];
        for limits in others {
            let mut tm = TimeManager::new(&limits, Color::White, 0.0);
            assert_eq!(tm.hard_deadline(), None);
            assert_eq!(tm.target(), None);
            assert!(tm.iteration_done(e4, 0, 1e12));
            assert!(tm.iteration_done(d4, -900, 1e12));
        }
    }
}
