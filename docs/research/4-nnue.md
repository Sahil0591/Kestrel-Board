# v3 step 4: NNUE

Reading plan step 4 of the v3 roadmap: what an efficiently updatable neural network evaluation is, how the first network is laid out, how it is quantised, and what it is trained on. The exact contract that Kestrel's trainer setup, exporter and inference must agree on is in `docs/ML_PIPELINE.md` (section 2); this file explains where it comes from. Nothing in the code is changed by this step.

Everything below is summarised in our own words. Code from the sources is not copied into Kestrel.

## What was read

| Source | Read | Notes |
|---|---|---|
| Yu Nasu (2018), "Efficiently Updatable Neural-Network-based Evaluation Functions for Computer Shogi" | English translation (https://github.com/asdfjkl/nnue, `nnue_en.tex`) | The original is Japanese (https://github.com/ynasu87/nnue/blob/master/docs/nnue.pdf). The paper itself says it contains no experimental results. |
| Stockfish trainer documentation, `docs/nnue.md` (https://github.com/official-stockfish/nnue-pytorch) | yes | Long; the parts on feature sets, the accumulator, quantisation, loss and SIMD were read closely. Its larger multi-layer networks were skimmed. |
| Chess Programming Wiki, "NNUE" | yes | History and links to the paper. |
| bullet (https://github.com/jw1912/bullet, `main` at `d8a6bee`, 2026-11-27): `examples/simple.rs`, `docs/3-data.md`, `docs/4-saved-networks.md`, `crates/bullet_lib/src/game/inputs/chess768.rs`, `crates/utils/src/convert.rs` | yes | The trainer we use; it fixes the feature indexing and the file layout. MIT licence. |
| bulletformat (https://github.com/jw1912/bulletformat), `src/chess.rs` | yes | The 32-byte training record and how a text line becomes one. |
| Lichess evaluation database (https://database.lichess.org/#evals) | page only | Record format and licence (CC0). Not downloaded yet. |

## 1. The idea (Nasu)

Shogi engines before NNUE scored positions with large linear models over piece relations: fast, because after a move only the few terms that involve the moved pieces change, but unable to express anything non-linear. Nasu's observation is that the same trick works for the **first layer of a neural network**:

- The input is a long, very sparse 0/1 vector (which piece stands on which square).
- The first layer is a matrix multiply, so its output is just the sum of the weight columns of the active inputs (plus the bias).
- A move switches only a handful of inputs off and on, so the first layer's output after the move is the output before it, minus the columns of the inputs that went off, plus those that came on. This running sum is the **accumulator**.
- Everything after the first layer is small and is computed fresh at each evaluation.

So the first layer can be huge (Nasu's has about 125,000 inputs into 256 neurons) at almost no cost per move, and the expensive non-linear part stays tiny (Nasu: `512 -> 32 -> 32 -> 1`). The paper also uses clipped ReLU so that activations stay in `[0, 1]`, which makes integer arithmetic possible: 16-bit integers in the first layer and 8-bit after it, with AVX2 instructions. Its input encoding, HalfKP, indexes every non-king piece by the square of the own king, from each side's point of view, giving two half-networks that are concatenated.

Stockfish adopted this in 2020 (version 12), and nearly every strong engine has used some form of it since.

## 2. Two perspectives

Each position is encoded twice: once as seen by White and once as seen by Black, each with its own accumulator, using **the same weights** (the board is mirrored for Black, so that "my pawn on my second rank" is one input for both sides). The two accumulators are then concatenated **side to move first**. Because the output layer sees "us" and "them" in a fixed order, the network knows whose turn it is without a separate input, and a score always comes out from the side to move's point of view, which is what Kestrel's `Evaluator` returns.

## 3. Kestrel's first network: `(768 -> 128)x2 -> 1`, SCReLU

Decided in `docs/research/0-approach.md` (section 3), from bullet's `simple` example:

- **Inputs: 768** = 2 colours (ours, theirs) x 6 piece types x 64 squares, per perspective. No king buckets yet, so a king move is an ordinary update and never forces a recomputation from scratch.
- **Hidden: 128 neurons per perspective**, 256 after concatenation.
- **Activation: SCReLU**, the square of clipped ReLU, `clamp(x, 0, 1)^2`. Squaring gives the single output neuron something non-linear to work with even without a second hidden layer.
- **Output: one neuron**, read as a score; during training it goes through a sigmoid to become a win probability.

Feature index for perspective `p` (White or Black), for a piece of colour `c` and type `t` (pawn 0 to king 5) on square `s` (a1 = 0, h8 = 63, as in Kestrel's `Square`):

```
index(p, c, t, s) = (c == p ? 0 : 384) + 64 * t + (p == White ? s : s ^ 56)
```

`s ^ 56` flips the rank (a1 becomes a8). This is what bullet's `Chess768` produces from its stored records: bulletformat stores each position from the side to move's view (for Black to move it flips the squares and swaps the colours), and `Chess768` gives the side to move's index as `our/their offset + 64 * type + square` and the other side's index with the colours swapped and the square flipped again. Section 2 of `docs/ML_PIPELINE.md` has a worked example that the tests pin down.

**Updates per move**, from the moving side's point of view and applied to both accumulators: a quiet move removes one feature and adds one; a capture removes two and adds one; en passant the same; castling removes two (king, rook) and adds two; a promotion removes the pawn (and a captured piece) and adds the promoted piece. At most four columns per accumulator.

## 4. Quantisation

Training is in floating point; the engine runs on integers, because integer SIMD is fast and because integer sums are exact, so the accumulator after a long line of makes and unmakes is bit-identical to one computed from scratch (floating point would drift).

The scheme bullet's `simple` example uses, which Kestrel adopts:

| Tensor | Float shape | Stored as | Scale |
|---|---|---|---|
| Feature weights | 768 x 128 | `i16` | `QA = 255` |
| Feature bias | 128 | `i16` | `QA` |
| Output weights | 256 (us 128, then them 128) | `i16` | `QB = 64` |
| Output bias | 1 | `i16` | `QA * QB` |

- **Accumulator:** `i16`, starts at the bias and adds the active columns. With at most 32 pieces and the trainer's weight clipping (bullet's AdamW keeps every weight in `[-1.98, 1.98]`, so at most 505 after scaling) the true sum cannot reach the `i16` limit in practice; bullet refuses to write the quantised file if any stored value overflows.
- **SCReLU in integers:** clamp each accumulator value to `[0, QA]` and square it, giving a value scaled by `QA * QA`. Multiplying by an output weight (scale `QB`) and summing in `i32` gives `QA * QA * QB`. Divide by `QA` once to get `QA * QB`, add the bias (also `QA * QB`), multiply by the evaluation scale 400 and divide by `QA * QB`: the result is centipawns.
- **Why the sum fits:** 256 terms of at most `255 * 255 * 127` are about 2.1 x 10^9, just under the `i32` limit; real networks stay far below it. The SIMD versions use a known reordering (clamp to `v`, compute `v * w` in 16 bits, which fits because `255 * 127 < 32768`, then multiply by `v` again with a widening dot product) so they never overflow either.
- **Rounding:** bullet's `.round()` setting rounds to the nearest integer when quantising; without it values are truncated.
- **The checker:** the PyTorch side of `training/` will load the float weights, compute the same network in floating point and in emulated integers, and compare both against the engine's output on a fixed set of positions. A mismatch beyond the quantisation error means the indexing or the file layout is wrong, which is the usual first bug in a new NNUE.

## 5. Training targets and loss

- The network's output `o` (in centipawns / 400 before the sigmoid) is compared with a **target in `[0, 1]`**: `target = wdl * result + (1 - wdl) * sigmoid(score / 400)`, where `score` is the label in centipawns from the side to move's view and `result` is the game result (1, 0.5, 0) from the side to move's view.
- **Loss:** squared error between `sigmoid(o)` and the target, as in bullet's example. The Stockfish documentation notes that cross-entropy can do better and that Stockfish uses a power above 2; both are later experiments, not for network 1.
- **`wdl` vs `lambda`:** bullet's `wdl` is the weight on the game result; the Stockfish trainer's `lambda` is the weight on the evaluation. `lambda = 1 - wdl`.
- **Network 1 uses `wdl = 0`.** The Lichess evaluation database has no game results at all: its positions come from the analysis board, not from finished games. The result field in the training records is filled with a placeholder (a draw) and carries zero weight. Network 2, from self-play, has real results and can blend them in.
- **Mates:** the database gives `mate` instead of `cp` for forced mates. Those positions are skipped; a mate score has no centipawn value to learn from, and the search finds mates by itself.
- **Scale 400:** the sigmoid's scale only changes how centipawns map to win probability; it has to be the same in the trainer and the engine, nothing else.

## 6. Training data for network 1

The Lichess evaluation database (CC0): one JSON line per position, `fen` plus a list of evaluations at different depths, each with one or more principal variations carrying `cp` or `mate`. About 419 million positions (December 2026). Kestrel's extractor:

1. Picks the deepest evaluation and its first line, as Lichess recommends.
2. Skips mates, positions in check, and positions whose best move is a capture or a promotion (their static evaluation is not what the quiet position is worth, the usual NNUE filter; bullet's Stockfish example filters the same way).
3. Skips positions with an absolute score above 3000 cp: lopsided positions teach little and are decided by search anyway.
4. Converts each line to bullet's text format `<FEN> | <score> | <result>`, with the score from **White's** point of view as that format requires (the database's `cp` is already from White's view), and result `0.5`.
5. Converts that to bulletformat with `bullet-utils convert`, then shuffles.

**Bias to watch:** analysis-board positions over-represent openings, puzzles and famous games, unlike the positions Kestrel's search actually meets. That is one reason network 2 is trained on self-play. Duplicates are already removed by Lichess (one record per FEN).

**How much:** the Stockfish documentation and the TalkChess threads behind section 3 of `0-approach.md` agree that small first networks keep improving up to a few hundred million positions. Network 1 starts with what the filter leaves from the whole database: 254.7 million positions in the first run, at 32 bytes each in bulletformat (8.1 GB).

**Training time:** bullet's `simple` schedule is 40 superbatches of 6104 batches of 16,384 positions, about 4 billion positions seen. On the development laptop's RTX 3050 (4 GB) the speed is not known yet; it is measured on a short run first, and the schedule is sized so one run stays under 3 hours (or the owner is asked first).

## 7. Inference in Kestrel

- **Where the accumulator lives:** the search already makes and unmakes moves on one `Board`. Kestrel keeps a stack of accumulator pairs indexed by ply, next to the search stack; `make_move` records which features changed, and the evaluation pushes the new accumulator from the parent's. Unmaking a move only pops. A null move copies the parent's accumulators (nothing on the board changed; the side to move flips, which only changes the order in which the two are read).
- **Lazy updates:** many nodes are cut off before they are evaluated, so the update can be done on demand at evaluation time, walking up to the last computed ancestor. This is a speed refinement for later; the first version updates on every move.
- **Correctness tests:** after every make and unmake in a perft-style walk, the incremental accumulator must equal one computed from scratch, for both perspectives; the evaluation must be identical for a position and its colour-flipped mirror (with the side to move swapped) because the weights are shared.
- **The network file** is embedded in the binary (`include_bytes!`), so the native engine and `kestrel.wasm` need no separate download. Size: `(768 * 128 + 128 + 256 + 1) * 2` bytes, about 197 KB, padded by bullet to a multiple of 64 bytes.
- **SIMD:** `i16` add and subtract for the accumulator, and the clamp, multiply and widening dot product for the output, with AVX2 on x86-64, NEON on ARM and `simd128` in WebAssembly (step 5 notes), each with a scalar fallback that gives identical results.

## 8. Order of work

The tasks in `docs/ROADMAP.md` (Tasks: v3b) follow this file: dataset pipeline (section 6), first network with bullet (sections 3 and 5), quantised export and the PyTorch checker (section 4), the accumulator in the engine (section 7), then the SPRT against the best v3a build. A network change is an engine change: it is SPRT-tested like any search change, with bounds `[0, 5]`.
