# ML pipeline

Two models, both trained offline on my GPU and shipped to the browser as static weight files:

1. **NNUE**: replaces the engine's hand-written evaluation (v3)
2. **WDL predictor**: turns an engine eval into real win/draw/loss chances for human players (v4)

## 1. Building the dataset

```mermaid
flowchart LR
    LE["Lichess evaluation database<br/>positions scored by Stockfish"] --> EX
    LG["Fallback: Lichess games 2200+<br/>labelled with Stockfish depth 10"] --> EX
    EX["Extract positions"] --> FI["Filter<br/>skip checks, captures,<br/>first 8 plies, duplicates"]
    FI --> MIX["Blend eval<br/>with game result"]
    MIX --> DS[("Training set<br/>50 to 200 million<br/>positions")]
```

Decided in [research/0-approach.md](research/0-approach.md): network 1 learns from the Lichess evaluation database, already scored by Stockfish, so no labelling run is needed; network 2 learns from Kestrel's own self-play (section 3).

Why engine labels instead of game results alone: one mistake late in a won game would otherwise teach the network that the position before it was good.

## 2. NNUE network

```mermaid
flowchart LR
    IN["Input<br/>768 features per side<br/>piece × colour × square"] --> ACC["Accumulator<br/>128 neurons per side"]
    ACC --> ACT["SCReLU"]
    ACT --> OUT["Output<br/>1 score"]
```

- **First network:** `(768 -> 128)x2 -> 1` with SCReLU, the same as the `simple` example of the bullet trainer (Rust, CUDA), quantised with `QA = 255`, `QB = 64` and scale 400.
- **Efficiently updatable:** a move changes only 2-4 inputs, so the engine adds/subtracts those weights instead of recomputing the first layer.
- Trained in floating point on CUDA, quantised to integers for the engine.
- Later: king input buckets, output buckets by piece count, a wider hidden layer (256, then 512).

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
