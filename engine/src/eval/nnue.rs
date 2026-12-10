//! NNUE evaluation (v3b): version 1 of the network contract in `docs/ML_PIPELINE.md`
//! (section 2), `(768 -> HIDDEN)x2 -> 1` (256 hidden neurons) with SCReLU, quantised with `QA = 255`, `QB = 64` and
//! scale 400. The reasoning is in `docs/research/4-nnue.md`.
//!
//! Each perspective (White, Black) has an accumulator: the first layer's output, the bias plus
//! the weight columns of every piece on the board. The search reports every move it makes and
//! unmakes ([`Evaluator::make_move`] and friends); [`Nnue`] keeps one entry per ply holding the
//! features the move changed, and only brings the accumulators up to date when a position is
//! actually evaluated (many moves are made and unmade by pruning without an evaluation).

use std::sync::OnceLock;

use super::{simd, Evaluator};
use crate::board::{Board, Color, Move, PieceType, Square};

/// Inputs per perspective: 2 colours x 6 piece types x 64 squares.
pub const INPUTS: usize = 768;
/// Hidden neurons per perspective.
pub const HIDDEN: usize = 256;
/// Quantisation of the first layer.
pub const QA: i32 = 255;
/// Quantisation of the output weights.
pub const QB: i32 = 64;
/// Centipawns per unit of network output.
pub const SCALE: i32 = 400;
/// First bytes of a `.nnue` file.
pub const MAGIC: &[u8; 8] = b"KSTRLNN1";
const HEADER: usize = 16;
const BODY: usize = 2 * (INPUTS * HIDDEN + HIDDEN + 2 * HIDDEN + 1);
/// Size of a version 1 `.nnue` file with [`HIDDEN`] hidden neurons.
pub const FILE_SIZE: usize = (HEADER + BODY).div_ceil(64) * 64;

/// The network embedded in the engine.
static EMBEDDED: &[u8] = include_bytes!("../../nets/kestrel.nnue");

/// Input index of a piece of `color` and `kind` on `square` (a1 = 0) seen from `perspective`.
#[inline]
pub fn feature(perspective: Color, color: Color, kind: PieceType, square: usize) -> usize {
    let side = if color == perspective { 0 } else { 384 };
    let sq = if perspective == Color::White {
        square
    } else {
        square ^ 56
    };
    side + 64 * kind.index() + sq
}

/// One perspective's first-layer output.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[repr(C, align(64))]
pub struct Accumulator(pub [i16; HIDDEN]);

impl Accumulator {
    #[inline]
    fn add(&mut self, column: &Accumulator) {
        simd::update(&mut self.0, &[], &[&column.0]);
    }
}

/// A `.nnue` file that cannot be used.
#[derive(Debug, PartialEq, Eq)]
pub enum NnueError {
    /// The file does not start with [`MAGIC`].
    BadMagic,
    /// The hidden size is not [`HIDDEN`].
    BadHiddenSize(u32),
    /// The file is not [`FILE_SIZE`] bytes long.
    BadLength(usize),
    /// An output weight is beyond [`simd::MAX_OUTPUT_WEIGHT`], so the vector code could
    /// overflow (the trainer's weight clipping keeps them far below).
    OutputWeightTooLarge(i16),
}

/// Quantised weights.
pub struct Network {
    /// Input `i`'s column of the first layer.
    w0: Vec<Accumulator>,
    b0: Accumulator,
    /// Output weights: the side to move's half, then the other side's.
    w1: [i16; 2 * HIDDEN],
    b1: i16,
}

impl Network {
    /// Reads a version 1 `.nnue` file.
    pub fn from_bytes(data: &[u8]) -> Result<Network, NnueError> {
        if data.len() < HEADER || &data[..8] != MAGIC {
            return Err(NnueError::BadMagic);
        }
        let hidden = u32::from_le_bytes(data[8..12].try_into().expect("4 bytes"));
        if hidden as usize != HIDDEN {
            return Err(NnueError::BadHiddenSize(hidden));
        }
        if data.len() != FILE_SIZE {
            return Err(NnueError::BadLength(data.len()));
        }
        let mut values = data[HEADER..HEADER + BODY]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&c| i16::from_le_bytes(c));
        let mut column = || {
            let mut acc = Accumulator([0; HIDDEN]);
            for v in acc.0.iter_mut() {
                *v = values.next().expect("length checked");
            }
            acc
        };
        let w0 = (0..INPUTS).map(|_| column()).collect();
        let b0 = column();
        let us = column();
        let them = column();
        let mut w1 = [0; 2 * HIDDEN];
        w1[..HIDDEN].copy_from_slice(&us.0);
        w1[HIDDEN..].copy_from_slice(&them.0);
        let b1 = values.next().expect("length checked");
        if let Some(&w) = w1.iter().find(|w| w.abs() > simd::MAX_OUTPUT_WEIGHT) {
            return Err(NnueError::OutputWeightTooLarge(w));
        }
        Ok(Network { w0, b0, w1, b1 })
    }

    /// The network built into the engine.
    pub fn embedded() -> &'static Network {
        static NET: OnceLock<Network> = OnceLock::new();
        NET.get_or_init(|| Network::from_bytes(EMBEDDED).expect("embedded network is valid"))
    }

    /// Both accumulators of `board` computed from scratch, indexed by [`Color::index`].
    pub fn refresh(&self, board: &Board) -> [Accumulator; 2] {
        let mut accs = [self.b0; 2];
        for sq in 0..64u8 {
            if let Some(p) = board.piece_on(Square::from_index(sq)) {
                for perspective in [Color::White, Color::Black] {
                    let f = feature(perspective, p.color, p.kind, sq as usize);
                    accs[perspective.index()].add(&self.w0[f]);
                }
            }
        }
        accs
    }

    /// Score in centipawns for the side whose accumulator is `us`.
    pub fn output(&self, us: &Accumulator, them: &Accumulator) -> i32 {
        let sum = simd::screlu_dot(&us.0, &self.w1[..HIDDEN])
            + simd::screlu_dot(&them.0, &self.w1[HIDDEN..]);
        (sum / QA + i32::from(self.b1)) * SCALE / (QA * QB)
    }

    /// Score of `board` from the side to move's view, computed from scratch.
    pub fn evaluate_scratch(&self, board: &Board) -> i32 {
        let accs = self.refresh(board);
        let us = board.side_to_move();
        self.output(&accs[us.index()], &accs[(!us).index()])
    }
}

/// Features a move switches off and on: at most two of each (castling).
#[derive(Clone, Copy, Default)]
struct Delta {
    sub: [(u8, u8, u8); 2],
    add: [(u8, u8, u8); 2],
    nsub: u8,
    nadd: u8,
}

impl Delta {
    fn sub(&mut self, color: Color, kind: PieceType, sq: usize) {
        self.sub[self.nsub as usize] = (color as u8, kind as u8, sq as u8);
        self.nsub += 1;
    }

    fn add(&mut self, color: Color, kind: PieceType, sq: usize) {
        self.add[self.nadd as usize] = (color as u8, kind as u8, sq as u8);
        self.nadd += 1;
    }

    /// The features `mv` changes, from the position before it.
    fn of(board: &Board, mv: Move) -> Delta {
        let mut d = Delta::default();
        let us = board.side_to_move();
        let from = mv.from().index();
        let to = mv.to().index();
        let kind = board.moved_piece(mv).expect("a piece on the from square");
        d.sub(us, kind, from);
        if mv.is_en_passant() {
            d.sub(!us, PieceType::Pawn, to ^ 8);
        } else if let Some(captured) = board.captured_piece(mv) {
            d.sub(!us, captured, to);
        }
        if mv.is_castle() {
            let (rook_from, rook_to) = if to > from {
                (to + 1, to - 1)
            } else {
                (to - 2, to + 1)
            };
            d.sub(us, PieceType::Rook, rook_from);
            d.add(us, PieceType::Rook, rook_to);
        }
        d.add(us, mv.promotion().unwrap_or(kind), to);
        d
    }
}

#[derive(Clone, Copy)]
struct Entry {
    accs: [Accumulator; 2],
    /// False until the accumulators reflect this ply's position.
    computed: bool,
    delta: Delta,
}

/// The NNUE evaluator with its accumulator stack.
pub struct Nnue {
    net: &'static Network,
    stack: Vec<Entry>,
}

impl Nnue {
    /// An evaluator using the embedded network.
    pub fn new() -> Nnue {
        Nnue::with_network(Network::embedded())
    }

    /// An evaluator using `net`.
    pub fn with_network(net: &'static Network) -> Nnue {
        Nnue {
            net,
            stack: Vec::with_capacity(crate::search::MAX_PLY + 8),
        }
    }

    fn entry(&self) -> Entry {
        Entry {
            accs: [self.net.b0; 2],
            computed: false,
            delta: Delta::default(),
        }
    }

    /// Brings the top entry up to date from the deepest computed one below it.
    fn update(&mut self, board: &Board) {
        let top = self.stack.len() - 1;
        let mut base = top;
        while !self.stack[base].computed {
            if base == 0 {
                self.stack[0].accs = self.net.refresh(board);
                self.stack[0].computed = true;
                // Only valid when the stack has one entry: a refresh describes `board`.
                debug_assert_eq!(top, 0);
                return;
            }
            base -= 1;
        }
        for i in base + 1..=top {
            let mut accs = self.stack[i - 1].accs;
            let d = self.stack[i].delta;
            let w0 = &self.net.w0;
            for side in [Color::White, Color::Black] {
                let column =
                    |&(c, k, s): &(u8, u8, u8)| &w0[feature(side, color(c), kind(k), s as usize)].0;
                let sub: [&[i16; HIDDEN]; 2] = [column(&d.sub[0]), column(&d.sub[1])];
                let add: [&[i16; HIDDEN]; 2] = [column(&d.add[0]), column(&d.add[1])];
                simd::update(
                    &mut accs[side.index()].0,
                    &sub[..d.nsub as usize],
                    &add[..d.nadd as usize],
                );
            }
            self.stack[i].accs = accs;
            self.stack[i].computed = true;
        }
    }
}

fn color(c: u8) -> Color {
    if c == 0 {
        Color::White
    } else {
        Color::Black
    }
}

fn kind(k: u8) -> PieceType {
    PieceType::from_index(k as usize)
}

impl Default for Nnue {
    fn default() -> Nnue {
        Nnue::new()
    }
}

impl Evaluator for Nnue {
    fn evaluate(&mut self, board: &Board) -> i32 {
        if self.stack.is_empty() {
            self.reset(board);
        }
        self.update(board);
        let accs = &self.stack.last().expect("not empty").accs;
        let us = board.side_to_move();
        self.net.output(&accs[us.index()], &accs[(!us).index()])
    }

    fn reset(&mut self, board: &Board) {
        self.stack.clear();
        let mut e = self.entry();
        e.accs = self.net.refresh(board);
        e.computed = true;
        self.stack.push(e);
    }

    fn make_move(&mut self, board: &Board, mv: Move) {
        let mut e = self.entry();
        e.delta = Delta::of(board, mv);
        self.stack.push(e);
    }

    fn unmake_move(&mut self) {
        self.stack.pop();
    }

    fn make_null_move(&mut self) {
        // Nothing on the board changes: an empty delta copies the parent's accumulators.
        let e = self.entry();
        self.stack.push(e);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const POSITIONS: [&str; 5] = [
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        // Castling both ways, en passant and promotions are all reachable within three plies.
        "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
        "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
        "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8",
    ];

    fn walk(nnue: &mut Nnue, board: &mut Board, depth: u32, null_done: bool) -> u64 {
        let net = Network::embedded();
        assert_eq!(
            nnue.evaluate(board),
            net.evaluate_scratch(board),
            "{}",
            board.to_fen()
        );
        if depth == 0 {
            return 1;
        }
        let mut nodes = 1;
        if !null_done && !board.in_check() {
            nnue.make_null_move();
            board.make_null_move();
            nodes += walk(nnue, board, depth - 1, true);
            board.unmake_null_move();
            nnue.unmake_move();
        }
        for mv in board.legal_moves().iter().copied() {
            nnue.make_move(board, mv);
            board.make_move(mv);
            // Evaluating only some children also exercises the lazy catch-up over several plies.
            if mv.to().index() % 3 != 0 {
                nodes += walk(nnue, board, depth - 1, null_done);
            } else if depth >= 2 {
                for reply in board.legal_moves().iter().copied().take(3) {
                    nnue.make_move(board, reply);
                    board.make_move(reply);
                    nodes += walk(nnue, board, depth - 2, null_done);
                    board.unmake_move();
                    nnue.unmake_move();
                }
            }
            board.unmake_move();
            nnue.unmake_move();
        }
        nodes
    }

    /// The same network evaluated from scratch every time.
    struct Scratch;

    impl Evaluator for Scratch {
        fn evaluate(&mut self, board: &Board) -> i32 {
            Network::embedded().evaluate_scratch(board)
        }
    }

    #[test]
    fn search_with_incremental_updates_matches_scratch() {
        use crate::search::Searcher;
        use std::sync::atomic::AtomicBool;
        let stop = AtomicBool::new(false);
        for fen in POSITIONS.iter().chain(&["7k/8/8/8/8/8/R7/1R4K1 w - - 0 1"]) {
            let board = Board::from_fen(fen).unwrap();
            let mut fast = Searcher::with_evaluator(1, Box::new(Nnue::new()));
            let mut slow = Searcher::with_evaluator(1, Box::new(Scratch));
            for depth in 1..=6 {
                let a = fast.iterate(&board, depth, None, &stop).unwrap();
                let b = slow.iterate(&board, depth, None, &stop).unwrap();
                assert_eq!(
                    (a.score, a.nodes, a.best_move),
                    (b.score, b.nodes, b.best_move),
                    "{fen} depth {depth}"
                );
            }
        }
    }

    #[test]
    fn embedded_network_loads() {
        assert_eq!(EMBEDDED.len(), FILE_SIZE);
        assert_eq!(FILE_SIZE, 394_816);
        Network::embedded();
    }

    #[test]
    fn rejects_bad_files() {
        let mut data = EMBEDDED.to_vec();
        assert!(matches!(
            Network::from_bytes(&data[..FILE_SIZE - 64]),
            Err(NnueError::BadLength(_))
        ));
        data[8..12].copy_from_slice(&64u32.to_le_bytes());
        assert_eq!(
            Network::from_bytes(&data).err(),
            Some(NnueError::BadHiddenSize(64))
        );
        data[0] = b'X';
        assert_eq!(Network::from_bytes(&data).err(), Some(NnueError::BadMagic));
    }

    #[test]
    fn feature_indices_follow_the_contract() {
        // The worked example in docs/ML_PIPELINE.md.
        assert_eq!(feature(Color::White, Color::White, PieceType::Pawn, 12), 12);
        assert_eq!(
            feature(Color::Black, Color::White, PieceType::Pawn, 12),
            436
        );
        assert_eq!(feature(Color::White, Color::White, PieceType::King, 4), 324);
        assert_eq!(feature(Color::Black, Color::White, PieceType::King, 4), 764);
        assert_eq!(
            feature(Color::White, Color::Black, PieceType::King, 60),
            764
        );
        assert_eq!(
            feature(Color::Black, Color::Black, PieceType::King, 60),
            324
        );
    }

    #[test]
    fn incremental_matches_scratch() {
        for fen in POSITIONS {
            let mut board = Board::from_fen(fen).unwrap();
            let mut nnue = Nnue::new();
            nnue.reset(&board);
            let nodes = walk(&mut nnue, &mut board, 3, false);
            assert!(nodes > 100, "{fen}: {nodes}");
            assert_eq!(nnue.stack.len(), 1);
        }
    }

    #[test]
    fn colour_mirror_scores_the_same() {
        for fen in POSITIONS {
            let fields: Vec<&str> = fen.split_whitespace().collect();
            let rows: Vec<String> = fields[0]
                .split('/')
                .rev()
                .map(|r| {
                    r.chars()
                        .map(|c| {
                            if c.is_ascii_uppercase() {
                                c.to_ascii_lowercase()
                            } else {
                                c.to_ascii_uppercase()
                            }
                        })
                        .collect()
                })
                .collect();
            let stm = if fields[1] == "w" { "b" } else { "w" };
            let mirrored = format!("{} {stm} - - 0 1", rows.join("/"));
            let net = Network::embedded();
            let a = net.evaluate_scratch(&Board::from_fen(fen).unwrap());
            let b = net.evaluate_scratch(&Board::from_fen(&mirrored).unwrap());
            assert_eq!(a, b, "{fen} vs {mirrored}");
        }
    }
}
