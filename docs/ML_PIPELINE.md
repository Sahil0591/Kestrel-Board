# ML pipeline

Two models, both trained offline on my GPU and shipped to the browser as static weight files:

1. **NNUE**: replaces the engine's hand-written evaluation (v3)
2. **WDL predictor**: turns an engine eval into real win/draw/loss chances for human players (v4)

## 1. Building the dataset

```mermaid
flowchart LR
    GM["GM games<br/>Caissabase, TWIC"] --> EX
    LI["Lichess database<br/>strong players"] --> EX
    EX["Extract positions"] --> FI["Filter<br/>skip opening book,<br/>skip mid-capture"]
    FI --> LAB["Label with Stockfish<br/>depth 8-12"]
    LAB --> MIX["Blend eval<br/>with game result"]
    MIX --> DS[("Training set<br/>tens of millions<br/>of positions")]
```

Why engine labels instead of game results alone: one mistake late in a won game would otherwise teach the network that the position before it was good.

## 2. NNUE network

```mermaid
flowchart LR
    IN["Input<br/>768 features<br/>piece × colour × square"] --> ACC["Accumulator<br/>256 neurons"]
    ACC --> ACT["Clipped ReLU"]
    ACT --> OUT["Output<br/>1 score"]
```

- **Efficiently updatable:** a move changes only 2-4 inputs, so the engine adds/subtracts those weights instead of recomputing the first layer.
- Trained in floating point on CUDA, quantised to integers for the engine.
- Later: king-bucketed inputs (HalfKP-style), larger hidden layer.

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
