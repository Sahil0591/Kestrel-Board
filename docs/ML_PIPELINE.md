# ML pipeline

Two models, both trained offline on my GPU and shipped to the browser as static weight files:

1. **NNUE**: replaces the engine's hand-written evaluation (v3)
2. **WDL predictor**: turns an engine eval into real win/draw/loss chances for human players (v4)

## 1. Building the dataset

```mermaid
flowchart LR
    LE["Lichess evaluation database<br/>positions scored by Stockfish"] --> EX
    SP["Later: Kestrel self-play<br/>scored by Kestrel"] --> EX
    EX["Extract positions<br/>deepest eval, first line"] --> FI["Filter<br/>skip mates, checks,<br/>capture or promotion best moves,<br/>scores above 3000 cp"]
    FI --> TXT["Text lines<br/>FEN | score | result"]
    TXT --> BF["bullet-utils convert<br/>+ shuffle"]
    BF --> DS[("Training set<br/>bulletformat,<br/>32 bytes per position")]
```

Decided in [research/0-approach.md](research/0-approach.md): network 1 learns from the Lichess evaluation database, already scored by Stockfish, so no labelling run is needed; network 2 learns from Kestrel's own self-play (section 3). The reasons behind each filter are in [research/4-nnue.md](research/4-nnue.md) (section 6).

**Running it:** `bash scripts/make-dataset.sh` streams the database (about 22.5 GB, never stored) through `training/extract` (Rust, using Kestrel's own board code for the check and capture filters), writes text lines, converts them with `bullet-utils convert --from text`, shuffles them with `bullet-utils shuffle` and deletes the text. Every 200th kept position goes to a validation file instead. Everything lands in `data/lichess-evals/` (gitignored): `train.bin` and `valid.bin`. Notes from the first run:

- Lichess writes castling as the king taking its own rook (`e1h1`); the extractor rewrites it to the king's two-square move before reading it.
- Scores are from White's point of view, as bullet's text format expects (checked on positions with a material lead, with either side to move).
- The first full run (2026-12-06, database dated 2026-12-02) read 418,731,891 records in 34 minutes and kept 254,692,764 (60.8%). Skipped: captures or promotions as the best move 82,058,800 (19.6%), mates 51,955,231 (12.4%), checks 24,508,462 (5.9%), scores above 3000 cp 5,464,217 (1.3%), unreadable 52,417. Another 12,010 set-up positions with more than 32 pieces were dropped by the converter (the extractor now skips them itself). Result: `train.bin` 253,407,341 positions (8.1 GB) and `valid.bin` 1,273,413, after 4 minutes of converting and shuffling.

Why engine labels instead of game results alone: one mistake late in a won game would otherwise teach the network that the position before it was good. The Lichess evaluation database has no game results at all, so network 1 learns from the evaluation only (`wdl = 0`); self-play data adds real results.

## 2. NNUE network

```mermaid
flowchart LR
    IN["Input<br/>768 features per side<br/>colour × piece × square"] --> ACC["Accumulator<br/>128 neurons per side"]
    ACC --> ACT["SCReLU"]
    ACT --> OUT["Output<br/>1 score"]
```

- **First network:** `(768 -> 128)x2 -> 1` with SCReLU, the same as the `simple` example of the bullet trainer (Rust, CUDA).
- **Efficiently updatable:** a move changes only 2 to 4 inputs, so the engine adds and subtracts those weights instead of recomputing the first layer.
- Trained in floating point on CUDA, quantised to integers for the engine.
- Later: king input buckets, output buckets by piece count, a wider hidden layer (256, then 512). Each changes the contract below and gets a new format version.

### Network contract (version 1)

The trainer setup (bullet), the exporter and checker (`training/`) and the engine's inference (`engine/src/eval/nnue.rs`) must all agree on this. The reasoning is in [research/4-nnue.md](research/4-nnue.md).

**Features.** Squares are numbered a1 = 0, b1 = 1, ..., h8 = 63. Piece types: pawn 0, knight 1, bishop 2, rook 3, queen 4, king 5. For perspective `p` (White or Black), a piece of colour `c` and type `t` on square `s` is input

```
index(p, c, t, s) = (c == p ? 0 : 384) + 64 * t + (p == White ? s : s ^ 56)
```

Every piece on the board, kings included, is one active input in each perspective (at most 32). This matches bullet's `Chess768` inputs on bulletformat records. Worked example, the starting position:

| Piece | White's index | Black's index |
|---|---|---|
| White pawn e2 (`s = 12`) | 0 + 0 + 12 = **12** | 384 + 0 + 52 = **436** |
| White king e1 (`s = 4`) | 0 + 320 + 4 = **324** | 384 + 320 + 60 = **764** |
| Black king e8 (`s = 60`) | 384 + 320 + 60 = **764** | 0 + 320 + 4 = **324** |
| Black pawn e7 (`s = 52`) | 384 + 0 + 52 = **436** | 0 + 0 + 12 = **12** |

**Network.** For each perspective, `acc[p] = b0 + sum of W0[:, i]` over its active inputs (128 values). With `us` the side to move and `them` the other side, the float network is

```
output = W1[0..128] . screlu(acc[us]) + W1[128..256] . screlu(acc[them]) + b1
screlu(x) = clamp(x, 0, 1)^2
score in centipawns = output * 400
```

**Quantisation.** `QA = 255`, `QB = 64`, evaluation scale `400`, rounded to the nearest integer:

| Tensor | Shape | Type | Scale |
|---|---|---|---|
| `W0` (feature weights) | 768 columns of 128 | `i16` | `QA` |
| `b0` (feature bias) | 128 | `i16` | `QA` |
| `W1` (output weights, `us` half then `them` half) | 256 | `i16` | `QB` |
| `b1` (output bias) | 1 | `i16` | `QA * QB` |

Integer evaluation, all sums in `i32`, divisions truncate toward zero (Rust `/`):

```
acc[p][j]  = b0[j] + sum over active inputs i of W0[i][j]            (i16, never overflows in practice)
v          = clamp(acc[p][j], 0, QA)
sum        = sum over j of v*v*W1[j] (us) + v*v*W1[128 + j] (them)    (scale QA*QA*QB)
eval_cp    = ((sum / QA) + b1) * 400 / (QA * QB)
```

**File format (`.nnue`, version 1).** Little-endian throughout.

| Offset | Bytes | Content |
|---|---|---|
| 0 | 8 | magic `KSTRLNN1` (ASCII) |
| 8 | 4 | `u32` hidden size, 128 |
| 12 | 4 | `u32` reserved, 0 |
| 16 | 196,608 | `W0`: 768 columns, each 128 `i16` (input `i`'s column at `16 + 256 * i`) |
| 196,624 | 256 | `b0`: 128 `i16` |
| 196,880 | 512 | `W1`: 256 `i16` |
| 197,392 | 2 | `b1`: `i16` |
| 197,394 | 46 | zero padding to a multiple of 64 bytes |

Total 197,440 bytes. Offsets 16 to 197,394 are the first 197,378 bytes of bullet's `quantised.bin` for the save format `l0w, l0b, l1w, l1b` (column-major, so each input's 128 weights are contiguous), unchanged; bullet pads its own file to 197,440 bytes, and the exporter drops that padding, adds the 16-byte header and pads again. The engine embeds the file with `include_bytes!` and refuses one with the wrong magic, hidden size or length.

**Wider hidden layer.** The hidden size in the header is a parameter of version 1, not a new version: with 256 hidden neurons every 128 above becomes 256 (each input's column is 256 `i16` at `16 + 512 * i`), and the file is 394,816 bytes (16 + 394,754, padded to a multiple of 64). The engine's `HIDDEN` constant must match the file; the trainer takes `--hidden 256` and the exporter `export(quantised_bin, out_path, hidden=256)` (`python -c "from kestrel_training.nnue import export; export(...)"`). Network 5 (256 hidden, network 4b's data and recipe: the self-play positions, 80 superbatches, `wdl = 0.3`) differs from the integer reference by 5.8 cp on average (maximum 26) on 400 self-play positions, and the engine with it searches about 10% fewer nodes a second than with network 4b (bench under the same load). (The same width on network 4's Lichess and self-play mix, trained first, was not tested once network 4b beat network 4.)

**Training records.** bulletformat `ChessBoard`, 32 bytes, made by `bullet-utils convert --from text` from lines `<FEN> | <score> | <result>`: `score` in centipawns from **White's** point of view, `result` `1.0`, `0.5` or `0.0` from White's point of view. Network 1 writes `0.5` for every result and trains with `wdl = 0.0`.

**Training target.** `target = wdl * result + (1 - wdl) * sigmoid(score / 400)`, both from the side to move's view; loss `(sigmoid(output) - target)^2`.

### Training, export and checks

Tools (all local, gitignored under `tools/`): bullet at commit `d8a6bee` (`git clone https://github.com/jw1912/bullet tools/bullet`, then `cargo build -r --package bullet-utils`), the CUDA Toolkit 12.9 with `CUDA_PATH` set, and PyTorch 2.11 with CUDA 12.8 in `training/.venv` (`pip install torch --index-url https://download.pytorch.org/whl/cu128`) for the checker. On the development laptop (RTX 3050 Laptop, 4 GB) `CARGO_HOME` and `PIP_CACHE_DIR` point into `tools/` because the system drive is nearly full.

```bash
# Train (training/trainer, a small crate around bullet_lib with the cuda feature)
cd training/trainer && cargo build --release
target/release/kestrel-trainer --id net1 --superbatches 40 --out ../../data/nets     ../../data/lichess-evals/train.bin ../../data/lichess-evals/valid.bin
# Export a checkpoint to the .nnue format, then check it
cd ../ && .venv/Scripts/python -m kestrel_training.nnue export ../data/nets/net1-40/quantised.bin net1.nnue
.venv/Scripts/python -m kestrel_training.check_nnue ../data/nets/net1-40 net1.nnue FENS.txt --engine ../engine/target/release/kestrel
```

- **Speed:** about 9.6 million positions a second on the RTX 3050, so one superbatch (100 million positions) takes about 10 seconds and the default 40 superbatches about 7 minutes.
- **The learning rate** decays along a cosine from 0.001 to 0.001 x 0.3^5 by the last superbatch. A run of one superbatch therefore trains at the final, tiny rate and learns almost nothing; use at least a few superbatches even for quick tests.
- **`kestrel_training.nnue`** reads bullet's `quantised.bin`, writes the `.nnue` file and evaluates positions in integers exactly as the engine does (the reference). Its contract tests pin the worked example, the file layout and the integer formula.
- **`kestrel_training.check_nnue`** compares, on a list of positions, the float network from bullet's `raw.bin` (computed with PyTorch) with the integer reference (a few centipawns of quantisation error is expected; more than 50 on any position fails, while a layout or indexing bug gives hundreds), and with `--engine` the engine's `eval` command with the reference (must be identical). On network 1: mean difference 4.7 cp, maximum 18 cp, engine identical on 400 of 400 validation positions. On 400 self-play positions, where scores run larger, network 1b differs by 5.5 cp on average (maximum 25) and network 3 by 7.0 (maximum 30).
- **Validation loss:** bullet ignores its test set ("Validation data not currently implemented"), so `python -m kestrel_training.validate ../data/lichess-evals/valid.bin CHECKPOINT...` computes it on the GPU from each checkpoint's float weights (`valid.bin` holds positions never trained on). Network 1 (40 superbatches): 0.006448. Network 1b, the same network trained for 120 superbatches (22 minutes): 0.006558 after 40, 0.006452 after 80 and 0.006400 after 120, so three times the training still improves on unseen positions rather than overfitting, and it gained about 10 Elo in an SPRT (`docs/RESULTS.md`). Network 1b is the one Kestrel uses. Network 3, trained the same way on the Lichess positions shuffled together with 50.6 million self-play positions (304 million in all, 22 minutes), scores 0.006428 on this Lichess validation set, which no longer measures what it is trained for.
- **Checking bullet's feature indexing:** the float network's loss on training positions, computed with our contract's indexing, matched the loss bullet reported (0.0053 against 0.0055); a different indexing would not fit the targets at all.

## 3. Self-play loop

```mermaid
flowchart LR
    NET["Network vN"] --> SP["Self-play games"]
    SP --> RL["Label positions<br/>with own search"]
    RL --> TR["Retrain"]
    TR --> NEW["Network vN+1"]
    NEW --> TEST{"SPRT test<br/>vs vN"}
    TEST -->|Stronger| NET2["Keep vN+1"]
    TEST -->|Not stronger| NET
    NET2 --> SP
```

Each loop moves the training data away from Stockfish and towards the engine's own understanding.

**Generating the games:** `kestrel datagen OUT.txt [games] [nodes] [seed]` (`engine/src/datagen.rs`) plays games of Kestrel against itself, and `scripts/datagen.sh` runs one process per core but one, each with its own seed, then converts and shuffles the lines like the Lichess data.

- **Openings:** 8 or 9 random legal moves from the starting position (so either side can be to move first); an opening is replaced when its score is beyond 1000 cp. Same seed, same games.
- **Moves:** a search of 5,000 nodes per move (about depth 7), with the transposition table and histories cleared at the start of each game.
- **Positions written:** as for the Lichess data, none in check, none where the search's best move is a capture or a promotion, none with a score beyond 3000 cp (so no mate scores). Each line carries the search score and the game's result, both from White's point of view.
- **Game end:** checkmate, stalemate, threefold repetition, the fifty-move rule or insufficient material; adjudicated as won once the score stays at 2500 cp or more for the same side for 4 plies, as drawn from ply 160 once it stays within 10 cp of zero for 12 plies, and drawn at ply 400.
- **Speed:** about 2,700 positions a second with 15 processes on the development laptop (about 100 positions per game), so 30 million positions take about 3 hours. The first run, `GAMES=33334 SEED=1001 bash scripts/datagen.sh` (15 processes), took 4 hours 50 minutes for 500,010 games and 50.6 million positions: about 101 positions a game, 37% won by White, 24% drawn, 39% won by Black.
- **Network 3:** `cat` of the Lichess `train.bin` and `selfplay.bin`, shuffled with `bullet-utils shuffle`, trained with `wdl = 0` like network 1b, since the Lichess positions carry no results.
- **Second round:** network 3 played `GAMES=16667 SEED=2001` (23.1 million positions, about 92 a game, 2.5 hours) and then `GAMES=19500 SEED=2101` (27.0 million, 2.7 hours), each into its own directory, for 100.8 million self-play positions in all. **Network 4** is network 3's recipe on the Lichess positions shuffled together with all of them (354 million in all, 21 minutes); on 400 self-play positions it differs from the integer reference by 7.4 cp on average (maximum 26).
- **Network 4b:** self-play positions only, the 100.8 million from both rounds (network 1b's 50.6 million, then `GAMES=16667 SEED=2001` and `GAMES=19500 SEED=2101` with network 3), shuffled, trained for 80 superbatches with `wdl = 0.3`, since self-play positions carry their game's result. On 400 self-play positions it differs from the integer reference by 11.1 cp on average (maximum 31).
- **Third round:** network 5 played `GAMES=29000 SEED=3001` (36.9 million positions, about 85 a game, 5 hours), for 137.6 million self-play positions in all. **Network 8** is network 5's design and recipe (256 hidden neurons, 80 superbatches, `wdl = 0.3`) on all of them, shuffled into `data/selfplay-all2`; on 400 self-play positions it differs from the integer reference by 6.9 cp on average (maximum 25).

## 4. WDL predictor

```mermaid
flowchart LR
    E["Engine eval"] --> M
    C["Clock times<br/>both players"] --> M
    R["Ratings"] --> M
    N["Move number"] --> M
    MAT["Material left"] --> M
    M["Small model"] --> O["Win % · Draw % · Loss %"]
```

- **Labels:** the actual results of millions of rated games.
- **Why it matters:** +0.8 from an engine can still be a likely draw between two GMs, and the picture changes when someone is short of time.

## 5. Code layout

The Python package `kestrel_training` in `training/src/` holds the NNUE export and checks; the dataset and WDL modules are still skeletons with docstrings only. PyTorch is only needed by `check_nnue` (and its test, skipped without it). The dataset for network 1 is built by a separate Rust crate, `training/extract` (`kestrel-extract`), because it has to read about 420 million JSON records and check each position with Kestrel's move generator; bullet itself lives outside the repository in `tools/bullet` (gitignored).

| Module | Stage |
|---|---|
| `training/extract/` (Rust) | Network 1's dataset from the Lichess evaluation database (section 1) |
| `dataset/extract.py`, `dataset/filter.py`, `dataset/label.py` | Building later datasets, for example from self-play (section 1) |
| `training/trainer/` (Rust, bullet) | Training the NNUE on CUDA (section 2) |
| `nnue.py` | The network contract in Python: `.nnue` export and the integer reference evaluation (section 2) |
| `check_nnue.py` | Checks an exported network against bullet's float weights (PyTorch) and the engine (section 2) |
| `validate.py` | Validation loss of bullet checkpoints on a bulletformat file (PyTorch, GPU) |
| `wdl.py` | WDL predictor (section 4, v4) |

## 6. What gets measured

| Model | Metric |
|---|---|
| NNUE | Elo gain vs previous version (SPRT self-play), training/validation loss |
| WDL predictor | Log loss and calibration vs actual results, compared with the plain eval curve |

These numbers go into the write-up and graphs in the README.
