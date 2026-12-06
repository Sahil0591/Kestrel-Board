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

**Training records.** bulletformat `ChessBoard`, 32 bytes, made by `bullet-utils convert --from text` from lines `<FEN> | <score> | <result>`: `score` in centipawns from **White's** point of view, `result` `1.0`, `0.5` or `0.0` from White's point of view. Network 1 writes `0.5` for every result and trains with `wdl = 0.0`.

**Training target.** `target = wdl * result + (1 - wdl) * sigmoid(score / 400)`, both from the side to move's view; loss `(sigmoid(output) - target)^2`.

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

The Python package `kestrel_training` in `training/src/` is a skeleton until v3; the modules exist with docstrings only and no PyTorch dependency yet.

| Module | Stage |
|---|---|
| `dataset/extract.py`, `dataset/filter.py`, `dataset/label.py` | Building the dataset (section 1) |
| `nnue.py` | NNUE network and training (section 2, v3) |
| `wdl.py` | WDL predictor (section 4, v4) |

## 6. What gets measured

| Model | Metric |
|---|---|
| NNUE | Elo gain vs previous version (SPRT self-play), training/validation loss |
| WDL predictor | Log loss and calibration vs actual results, compared with the plain eval curve |

These numbers go into the write-up and graphs in the README.
