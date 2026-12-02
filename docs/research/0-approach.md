# v3 approach: decisions and sources

How v3 makes Kestrel stronger, decided before any code is written. v3 has two milestones, each its own branch and pull request:

| Milestone | Branch | What |
|---|---|---|
| **v3a: Stronger search** | `v3-search` | A testing standard (SPRT), a review of the existing search, then search upgrades one at a time, each kept only if a match proves it gains strength |
| **v3b: Self-trained NNUE** | `v3-nnue` | A trained neural network evaluation in place of the hand-crafted one, first trained on Lichess evaluations, then retrained on Kestrel's own self-play |

The detailed plan per step lives in `docs/ROADMAP.md` (section v3) and in the per-step notes next to this file (`docs/research/<step>-<topic>.md`). The numbers below are as reported by their sources; Kestrel's own results go in `docs/RESULTS.md`.

## 1. Testing decides everything

A change is kept only when a match says it is stronger (or, for refactors, not weaker). Without that, most "improvements" to an engine are noise or quietly lose strength.

- **Method:** SPRT (sequential probability ratio test). The match keeps playing until the log-likelihood ratio (LLR) crosses an upper bound (accept: the change gains at least `elo1`) or a lower bound (reject: it gains at most `elo0`). With `alpha = beta = 0.05` both bounds sit at about +/-2.94.
- **Runner:** fastchess, which the Stockfish testing framework also uses locally.
- **Time control:** 8 seconds plus 0.08 per move, short enough for thousands of games and long enough that search changes behave as they would in real play.
- **Openings:** `UHO_Lichess_4852_v1.epd`, an unbalanced book (positions where one side is somewhat better) that makes games less drawish, so differences show up in fewer games. Played in random order with each opening repeated with colours swapped.
- **Bounds:** while Kestrel is under about 2500 Elo, gainers use `[0, 10]` and refactors or non-functional changes use `[-10, 0]`. Weak engines gain in bigger steps, so wider bounds finish faster. Above about 2500 the bounds tighten to `[0, 5]` and `[-5, 0]`.

Sources:
- Engine testing guide, SPRT chapter: https://dannyhammer.github.io/engine-testing-guide/sprt.html
- Fishtest wiki, running fastchess locally: https://official-stockfish.github.io/docs/fishtest-wiki/Running-Fastchess.html

## 2. Search upgrades, in this order

Kestrel already has PVS, quiescence, check extension, null move pruning, late move reductions, killers, history and a transposition table. The upgrades come in an order based on one hobby developer's measured gains on an engine of similar strength, and on how the techniques depend on each other (for example, history gravity makes history scores usable for pruning decisions later on):

| # | Technique | Reported gain |
|---|---|---|
| 1 | Aspiration windows | +17 Elo |
| 2 | Reverse futility pruning | +15 |
| 3 | Futility pruning | +10 |
| 4 | Late move pruning | not given separately |
| 5 | Static exchange evaluation (ordering and pruning) | not given separately |
| 6 | History gravity | +16 |
| 7 | Capture history | +14 |
| 8 | Continuation history | not given separately |
| 9 | Time management | +20 |
| 10 | Singular extensions | not given separately |

Gains do not simply add up: each one is measured against the build that already has the previous ones, and some techniques interact (pruning by move count, for example, depends on how good the move ordering is). That is why each technique gets its own SPRT against the current best build.

Sources:
- "The gruelling road to 2800 Elo" (kevlu8, Lichess blog): https://lichess.org/@/kevlu8/blog/the-gruelling-road-to-2800-elo/7xyxsA3T
- Collected notes on how Stockfish's search techniques interact: https://rentry.co/sf_wisdom

## 3. First network: `(768 -> 128)x2 -> 1`, SCReLU, trained with bullet

- **Inputs:** 768 features (6 piece types x 2 colours x 64 squares), seen from each side's perspective with shared weights.
- **Hidden layer:** 128 neurons per perspective. Small enough to train quickly on a laptop GPU and to run fast in the browser; it replaces the 256-neuron Clipped ReLU sketch from the original pipeline doc.
- **Activation:** SCReLU (squared clipped ReLU, `clamp(x, 0, 1)^2`), which trains better than plain clipped ReLU at this size.
- **Trainer:** bullet (Rust, CUDA), the trainer most strong hobby engines use. Its `simple` example is exactly this network, with `QA = 255`, `QB = 64`, evaluation scale 400 and batch size 16,384, so Kestrel's inference can match it from the start. The exact contract (feature indexing, quantisation, `.nnue` file format) is written into `docs/ML_PIPELINE.md` when v3b starts.
- **Watch out:** bullet's `wdl` setting is the weight on the game *result*; Kestrel's training docs use `lambda` as the weight on the *evaluation*. They are complements: `lambda = 1.0` (evaluation only) is `wdl = 0.0` in bullet.

Sources:
- bullet's `simple` example: https://github.com/jw1912/bullet/blob/main/examples/simple.rs
- TalkChess discussions on first networks for new engines: https://talkchess.com/viewtopic.php?p=979911 and https://www.talkchess.com/viewtopic.php?p=971067

## 4. Training data (decided)

- **Network 1:** positions from the Lichess evaluation database (positions scored by Stockfish, released under CC0). It is the faster route to a good first network: no labelling run needed.
- **Network 2:** Kestrel's own self-play, scored by Kestrel's search with network 1. This moves the network towards Kestrel's own understanding (the self-play loop in `docs/ML_PIPELINE.md`).
- **Not done:** bootstrapping network 1 from self-play with the hand-crafted evaluation. It is slower and gives a weaker first network.

Source: https://database.lichess.org/

## 5. Later network upgrades

After network 2, in this order, each SPRT-tested and checked for browser speed and `.wasm` size:
- **King input buckets:** separate input weights depending on where the king stands (about +80 Elo in the engine from section 2).
- **Output buckets:** separate output weights by the number of pieces left (about +14 Elo there).
- **Wider hidden layer:** 256, then 512.

Source: the kevlu8 blog in section 2.

## 6. Browser

- **SIMD:** WebAssembly `simd128` runs in current Chrome, Firefox and Safari, and Rust exposes it through `core::arch::wasm32`. The NNUE inner loops get a `simd128` path with a scalar fallback that gives identical results.
- **Threads:** only at the very end, and only with the project owner's approval, because they need `SharedArrayBuffer` and therefore COOP/COEP headers on Vercel, which must not break the Lichess stream or Stockfish loading.

Sources:
- V8 on WebAssembly SIMD: https://v8.dev/features/simd
- Rust `core::arch::wasm32`: https://doc.rust-lang.org/core/arch/wasm32/index.html

## 7. Rules for using sources

- Every idea is read in its source first, summarised in our own words in `docs/research/`, then built in Kestrel.
- Stockfish is a reference for checking understanding only: no code, comments or tuned constants are copied. Kestrel's parameters come from its own matches.
