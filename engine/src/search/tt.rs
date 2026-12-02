//! Transposition table: one entry per slot, depth-preferred replacement with ageing.
//!
//! An entry is replaced when the slot is empty, holds the same position, belongs to an older
//! search, or was searched less deeply than the new result. Mate scores are stored relative to
//! the node (see [`score_to_tt`] and [`score_from_tt`]) so they stay correct at any ply.

use super::MATE_BOUND;
use crate::board::Move;

/// Default size in MB (the UCI `Hash` option).
pub const DEFAULT_HASH_MB: usize = 16;

/// What a stored score says about the true score.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Bound {
    /// The exact score.
    Exact,
    /// A lower bound (the search failed high).
    Lower,
    /// An upper bound (the search failed low).
    Upper,
}

#[derive(Clone, Copy, Default)]
struct Slot {
    key: u64,
    mv: u16,
    score: i16,
    depth: u8,
    /// 0 empty, 1 exact, 2 lower, 3 upper.
    bound: u8,
    age: u8,
}

/// A probed entry.
#[derive(Clone, Copy, Debug)]
pub struct Entry {
    /// Best or refutation move, possibly [`Move::NULL`].
    pub mv: Move,
    /// Score, already adjusted to the probing node's ply.
    pub score: i32,
    /// Remaining depth the score was searched to.
    pub depth: i32,
    /// Bound type of `score`.
    pub bound: Bound,
}

/// The transposition table.
pub struct Tt {
    slots: Vec<Slot>,
    age: u8,
}

/// Converts a score at `ply` to the node-relative form stored in the table.
pub fn score_to_tt(score: i32, ply: usize) -> i32 {
    if score >= MATE_BOUND {
        score + ply as i32
    } else if score <= -MATE_BOUND {
        score - ply as i32
    } else {
        score
    }
}

/// Converts a stored score back to a score at `ply`.
pub fn score_from_tt(score: i32, ply: usize) -> i32 {
    if score >= MATE_BOUND {
        score - ply as i32
    } else if score <= -MATE_BOUND {
        score + ply as i32
    } else {
        score
    }
}

impl Tt {
    /// A table of `mb` megabytes (at least 1).
    pub fn new(mb: usize) -> Tt {
        let len = (mb.max(1) * 1024 * 1024 / std::mem::size_of::<Slot>()).max(1);
        Tt {
            slots: vec![Slot::default(); len],
            age: 0,
        }
    }

    /// Number of slots.
    pub fn len(&self) -> usize {
        self.slots.len()
    }

    /// True if the table has no slots (never the case for a table from [`Tt::new`]).
    pub fn is_empty(&self) -> bool {
        self.slots.is_empty()
    }

    /// Empties every slot and resets the age.
    pub fn clear(&mut self) {
        self.slots.fill(Slot::default());
        self.age = 0;
    }

    /// Starts a new search: entries from earlier searches become replaceable.
    pub fn new_search(&mut self) {
        self.age = self.age.wrapping_add(1);
    }

    #[inline]
    fn index(&self, key: u64) -> usize {
        ((key as u128 * self.slots.len() as u128) >> 64) as usize
    }

    /// Looks up `key`; `ply` adjusts mate scores.
    pub fn probe(&self, key: u64, ply: usize) -> Option<Entry> {
        let slot = self.slots[self.index(key)];
        if slot.bound == 0 || slot.key != key {
            return None;
        }
        let bound = match slot.bound {
            1 => Bound::Exact,
            2 => Bound::Lower,
            _ => Bound::Upper,
        };
        Some(Entry {
            mv: Move::from_raw(slot.mv),
            score: score_from_tt(slot.score as i32, ply),
            depth: slot.depth as i32,
            bound,
        })
    }

    /// Stores a result, following the replacement rule in the module docs.
    pub fn store(&mut self, key: u64, mv: Move, score: i32, depth: i32, bound: Bound, ply: usize) {
        let i = self.index(key);
        let age = self.age;
        let slot = &mut self.slots[i];
        let depth = depth.clamp(0, 255) as u8;
        let replace = slot.bound == 0 || slot.key == key || slot.age != age || depth >= slot.depth;
        if !replace {
            return;
        }
        let keep_move = slot.key == key && mv.is_null();
        *slot = Slot {
            key,
            mv: if keep_move { slot.mv } else { mv.raw() },
            score: score_to_tt(score, ply).clamp(i16::MIN as i32, i16::MAX as i32) as i16,
            depth,
            bound: match bound {
                Bound::Exact => 1,
                Bound::Lower => 2,
                Bound::Upper => 3,
            },
            age,
        };
    }

    /// Permille of the first 1000 slots used by the current search (UCI `hashfull`).
    pub fn hashfull(&self) -> u32 {
        let n = self.slots.len().min(1000);
        let used = self.slots[..n]
            .iter()
            .filter(|s| s.bound != 0 && s.age == self.age)
            .count();
        (used * 1000 / n.max(1)) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::board::Square;
    use crate::search::MATE;

    fn mv() -> Move {
        Move::new(Square::E1, Square::E2, Move::QUIET)
    }

    #[test]
    fn store_and_probe() {
        let mut tt = Tt::new(1);
        assert!(tt.probe(42, 0).is_none());
        tt.store(42, mv(), 17, 5, Bound::Lower, 0);
        let e = tt.probe(42, 0).unwrap();
        assert_eq!(
            (e.mv, e.score, e.depth, e.bound),
            (mv(), 17, 5, Bound::Lower)
        );
        tt.clear();
        assert!(tt.probe(42, 0).is_none());
    }

    #[test]
    fn depth_preferred_replacement() {
        let mut tt = Tt::new(1);
        let len = tt.len() as u64;
        // Two keys that land in the same slot.
        let a = 1u64 << 63;
        let b = a + (u64::MAX / len) / 4;
        assert_eq!(tt.index(a), tt.index(b));
        tt.store(a, mv(), 1, 8, Bound::Exact, 0);
        tt.store(b, mv(), 2, 3, Bound::Exact, 0);
        assert!(
            tt.probe(a, 0).is_some(),
            "shallower entry must not replace a deeper one"
        );
        tt.store(b, mv(), 2, 9, Bound::Exact, 0);
        assert!(tt.probe(b, 0).is_some());
        // An older search's entry is always replaceable.
        tt.new_search();
        tt.store(a, mv(), 1, 1, Bound::Exact, 0);
        assert!(tt.probe(a, 0).is_some());
    }

    #[test]
    fn mate_scores_are_ply_relative() {
        let mut tt = Tt::new(1);
        tt.store(7, mv(), MATE - 5, 4, Bound::Exact, 3);
        assert_eq!(tt.probe(7, 3).unwrap().score, MATE - 5);
        assert_eq!(tt.probe(7, 1).unwrap().score, MATE - 3);
    }

    #[test]
    fn null_move_store_keeps_the_stored_move() {
        let mut tt = Tt::new(1);
        tt.store(42, mv(), 30, 6, Bound::Lower, 0);
        tt.store(42, Move::NULL, -10, 7, Bound::Upper, 0);
        let e = tt.probe(42, 0).unwrap();
        assert_eq!(
            (e.mv, e.score, e.depth, e.bound),
            (mv(), -10, 7, Bound::Upper)
        );
    }
}
