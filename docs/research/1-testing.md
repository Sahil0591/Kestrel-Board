# v3 step 1: Testing first

Notes for reading plan step 1 of v3 (see `docs/ROADMAP.md` and section 1 of `docs/research/0-approach.md`). Goal: every search change in v3a is accepted or rejected by an SPRT match run with fastchess, the same way each time, and every result is written down.

Everything below is summarised in our own words. Where a source did not cover a point (for example the exact fastchess report text), that is said, and the point is marked as something to confirm on our own machine.

## 1. What SPRT is and why we use it

### The problem

Two builds of Kestrel differ by a small amount of strength, often 5 to 20 Elo. A fixed match of, say, 200 games cannot see a difference that small: the random spread of the result is larger than the effect. Playing a fixed, very large number of games for every change wastes hours on changes that are clearly good or clearly bad after a few hundred games. SPRT (sequential probability ratio test) solves both problems: it looks at the result after every game (or game pair) and stops as soon as the evidence is strong enough in either direction.

### The two hypotheses

We pick two Elo values before the test starts:

- **H0: the true difference is `elo0`.** For a gainer this is usually 0: "the change does nothing".
- **H1: the true difference is `elo1`.** For a gainer this is the smallest gain we care about, for example 10: "the change gains about 10 Elo".

The test does not estimate the Elo. It decides which of the two hypotheses the games support better. A change that truly gains 5 Elo with bounds `[0, 10]` sits halfway and may go either way; that is accepted by design.

### Error rates

- **alpha:** the chance of accepting H1 when H0 is true (a useless change gets in). We use 0.05.
- **beta:** the chance of accepting H0 when H1 is true (a real gain is thrown away). We use 0.05.

### The log-likelihood ratio (LLR) and its bounds

After each game the test computes the LLR: the natural log of "how likely are these results if H1 holds" divided by "how likely are they if H0 holds". Positive means the data favours H1, negative favours H0. It wanders up and down, and the test stops when it leaves the interval between two fixed bounds:

```
lower = ln( beta / (1 - alpha) )
upper = ln( (1 - beta) / alpha )
```

With `alpha = beta = 0.05`: `lower = ln(0.05 / 0.95) = -2.944` and `upper = ln(0.95 / 0.05) = +2.944`. Crossing the upper bound accepts H1 (keep the change), crossing the lower bound accepts H0 (reject it).

```mermaid
flowchart LR
    A[Play a game pair] --> B[Update LLR]
    B --> C{LLR >= +2.94?}
    C -- yes --> D[Accept H1: keep]
    C -- no --> E{LLR <= -2.94?}
    E -- yes --> F[Accept H0: reject]
    E -- no --> A
```

### How the LLR is computed

Modern testers (fastchess, OpenBench, fishtest) use a normal approximation (often called the generalised SPRT) rather than the exact likelihoods. Re-expressed:

1. Turn each result into a score. In the **trinomial** model each game is one sample with value 1 (win), 0.5 (draw) or 0 (loss). In the **pentanomial** model each game pair (same opening, colours swapped) is one sample with value 0, 0.5, 1, 1.5 or 2, divided by 2 so it is again between 0 and 1.
2. From the counts, compute the mean score `s` and the per-sample variance `var` of those values.
3. Convert `elo0` and `elo1` into expected scores `s0` and `s1` (how depends on the Elo model, see below).
4. With `N` samples (games, or pairs in the pentanomial model):

```
LLR ~= N * (s1 - s0) * (2*s - s0 - s1) / (2 * var)
```

Reading the formula: if the observed score `s` is exactly halfway between `s0` and `s1`, the LLR is zero. The further `s` is towards `s1`, and the more samples there are, the larger the LLR. A small `var` (few decisive outcomes, or pairs that tend to split evenly) makes each sample count for more.

The pentanomial model is the right one when games are played in pairs: the two games of a pair share an opening and are correlated, and the trinomial model would treat them as independent and get the variance wrong. The Match Statistics page notes that the five-outcome model handles both unbalanced openings and this pair correlation.

### Normalized vs logistic Elo, as fastchess reports them

- **Logistic Elo** is the usual Elo scale: an expected score `s` corresponds to `elo = -400 * log10(1/s - 1)`, and back `s = 1 / (1 + 10^(-elo/400))`. It depends on how drawish the conditions are: the same engine change shows a different Elo at a different time control or with a different book.
- **Normalized Elo (nElo)** divides the score excess `s - 0.5` by its standard deviation and rescales it. For a per-game spread `sigma`: `nElo = (800 / ln 10) * (s - 0.5) / sigma`. Because it is measured in units of noise, it tells directly how hard a difference is to detect, and it is far less sensitive to draw rate and book. In the pentanomial model the spread of a pair is converted to a per-game scale first (we did not find the exact constant in the sources read; it should be checked in fastchess's source if it ever matters).

fastchess's `-sprt` takes `model=normalized|logistic|bayesian`, and its manual gives **`normalized` as the default**. So in fastchess, `elo0` and `elo1` are nElo unless `model=logistic` is passed. The final report prints both: `Elo` (logistic) and `nElo` (normalized).

For Kestrel we pass `model=normalized` explicitly, so the command line itself records which scale the bounds refer to. The `[0, 10]` / `[-10, 0]` bounds from the engine testing guide are used as given on that scale. At typical draw rates one nElo point is somewhat less than one logistic Elo point, so the bounds are a little stricter than they look; that is acceptable.

## 2. Elo estimate and error bars from W/D/L

Given `W` wins, `D` draws, `L` losses and `N = W + D + L` games:

```
s      = (W + 0.5*D) / N                         # mean score
var    = ( W*(1-s)^2 + D*(0.5-s)^2 + L*(0-s)^2 ) / N   # per-game variance
se     = sqrt(var / N)                           # standard error of s
s_lo   = s - 1.96*se ;  s_hi = s + 1.96*se       # 95% interval for s
elo(x) = -400 * log10(1/x - 1)
Elo    = elo(s),  interval [elo(s_lo), elo(s_hi)]
```

The reported "+/-" is roughly half the width of that interval. The pentanomial version is the same calculation with pairs as samples: the five pair outcomes (0, 0.5, 1, 1.5, 2 points, halved) replace the three game outcomes, and `N` is the number of pairs.

A related number is LOS (likelihood of superiority): the probability that the new build really is the stronger one. Draws drop out of it; with only decisive games it is approximately `Phi((W - L) / sqrt(W + L))`, where `Phi` is the standard normal distribution function.

### Why game pairs reduce the games needed

Each opening is played twice, once with each colour. If an opening simply favours White, that advantage cancels inside the pair instead of adding noise to the total. In the pentanomial model this shows up as a smaller variance per pair than two independent games would have, and a smaller variance means the LLR grows faster for the same true Elo difference, so the test ends sooner.

### Why an unbalanced book (UHO) helps

At these speeds, strong engines draw many balanced positions. Draws carry little information: a draw-heavy match needs many games before the wins and losses separate. An unbalanced book such as `UHO_Lichess_4852_v1.epd` starts from positions where one side is clearly but not decisively better. Then the typical pair is "the favoured side wins both" (a 1-1 split, no information about which engine is better) unless one engine converts or defends better, which turns the pair into 1.5 or 0.5. Those uneven pairs are exactly the signal, and they appear more often than decisive games do from balanced starts. This only works together with pairing: without colour-swapped pairs the book's built-in advantage would swamp the result.

## 3. The fastchess command line for a Kestrel SPRT

Spellings below follow fastchess's manual (`man.md` in the repository) as read on 2026-12-02.

```bash
fastchess \
  -engine cmd=builds/kestrel-<new-hash> name=Kestrel-new \
  -engine cmd=builds/kestrel-<old-hash> name=Kestrel-old \
  -each proto=uci tc=8+0.08 option.Hash=16 \
  -openings file=tools/UHO_Lichess_4852_v1.epd format=epd order=random \
  -games 2 -repeat -rounds 20000 \
  -concurrency <cores - 1> \
  -sprt elo0=0 elo1=10 alpha=0.05 beta=0.05 model=normalized \
  -report penta=true \
  -ratinginterval 10 \
  -pgnout file=builds/matches/<new-hash>-vs-<old-hash>.pgn \
  -log file=builds/matches/<new-hash>-vs-<old-hash>.log level=warn \
  -recover
```

What each part does:

- **`-engine cmd=... name=...`** twice: the new build first, the old build second, so a positive Elo means "new is stronger".
- **`-each proto=uci tc=8+0.08 option.Hash=16`:** settings for both engines: UCI protocol, 8 seconds plus 0.08 seconds per move, 16 MB hash.
- **`-openings file=... format=epd order=random`:** opening positions from the EPD book in random order. `order` defaults to sequential, so `random` must be given. `-srand N` can fix the shuffle seed if a run must be reproducible.
- **`-games 2 -repeat -rounds N`:** each round plays two games from the same opening with colours swapped. In current fastchess `-repeat` is the same as `-games 2` (the manual says so); passing both is harmless and keeps the intent clear across versions. `-rounds` is the upper limit on rounds (game pairs). With `-sprt` the match stops early when the LLR crosses a bound, so this is only a safety cap.
- **`-concurrency N`:** games played at once; cores minus one (see section 4).
- **`-sprt elo0=.. elo1=.. alpha=0.05 beta=0.05 model=normalized`:** the test. Gainer: `elo0=0 elo1=10`. Non-regression: `elo0=-10 elo1=0`.
- **`-report penta=true`:** print pentanomial counts (default true, listed for clarity).
- **`-ratinginterval 10`:** print the running report every 10 games (the default).
- **`-pgnout file=...`:** save every game as PGN (SAN notation by default). Useful to look at losses or crashes afterwards.
- **`-log file=... level=warn`:** keep engine and runner warnings, for example illegal moves or time losses.
- **`-recover`:** if an engine crashes, restart it and keep going instead of ending the whole match. Crashes still have to be looked at: a crash is a bug even if the match passes.

The engine testing guide's example also uses `-randomseed`; that option is not in the current fastchess manual (the manual has `-srand SEED` instead), so we leave it out.

### Reading the final report

When the LLR crosses a bound, fastchess prints a final block. The sources read did not include a verbatim sample, so the layout below is from memory of fastchess output and must be checked on the first real run. It contains, in some form:

- the match title: engine names, time control, threads, hash, book;
- **Elo** (logistic) with its +/- error and **nElo** with its +/- error;
- **LOS** and the draw ratio;
- **Games, Wins, Losses, Draws, Points** (W/D/L are from the first engine's point of view, so Kestrel-new);
- **Ptnml(0-2):** five counts `[LL, LD, DD or WL, WD, WW]`: the number of pairs that scored 0, 0.5, 1, 1.5 and 2 points for the first engine;
- **LLR:** the current value, the two bounds (about -2.94 and +2.94) and the `[elo0, elo1]` interval.

How to read it:

- LLR at or above the upper bound: H1 accepted. For a gainer test, keep the change. For a non-regression test, the change is not worse than `elo0` (keep the refactor).
- LLR at or below the lower bound: H0 accepted, reject.
- The Elo +/- tells roughly how large the change is; it is biased by early stopping and only a rough guide. Do not keep or reject based on Elo alone.
- Ptnml: many pairs in the 0 and 2 buckets relative to 0.5 and 1.5 would suggest something odd (for example one engine losing on time in both games of many pairs). Healthy UHO matches have most pairs at 1, with the outcome decided by the 0.5 versus 1.5 counts.

The engine testing guide (which follows the OpenBench colour code) calls a passed gainer test green, a passed non-regression test blue, a failure red, and a failure where wins still were at least losses yellow. We use the same words in `docs/RESULTS.md`.

### UCI compliance check

`fastchess --compliance ENGINE_PATH [ARGS]` starts the engine with the given arguments and checks that it follows the UCI protocol, then reports whether it passed. It does not play a match. We expect it to cover the basic exchange (`uci`/`uciok`, `isready`/`readyok`, setting options, `position` and `go` leading to a `bestmove`), but the pages read do not list the checks, so read its output on the first run. For Kestrel:

```bash
fastchess --compliance builds/kestrel-<hash>
```

Run it once per build before its first SPRT, and always after any change to the UCI layer. A build that fails compliance is not tested further. (The README and manual only give the invocation.)

## 4. Practical rules

- **Bounds:** while Kestrel is below about 2500 Elo, gainers use `[0, 10]` and non-regression tests (refactors, speedups that should not change play, clean-ups) use `[-10, 0]`. Above about 2500 the bounds tighten to `[0, 5]` and `[-5, 0]`. Wider bounds finish sooner, and weak engines gain in bigger steps, so wide bounds lose little.
- **Concurrency:** number of CPU cores minus one, leaving one core for the operating system and fastchess itself. Physical cores, not hyperthreads, if timing looks unstable.
- **One match at a time:** two matches running together compete for CPU time and memory bandwidth. Engines then get less real time than the time control says and the results are no longer comparable with other runs; at 8+0.08 the risk of time losses also rises. Nothing else heavy (builds, browser games, training) should run during a test.
- **Keep every tested build:** copy each binary that enters a match to `builds/kestrel-<short-hash>` (the git short hash of the commit it was built from; add `-dirty` if the tree was not clean, and avoid testing dirty builds). Old builds are needed as opponents and to re-run a disputed result.
- **Log every result:** every finished SPRT, passed or failed, goes into `docs/RESULTS.md`: date, new and old hash, what changed, bounds, games, W/D/L, Ptnml, Elo +/-, nElo +/-, final LLR, verdict. Rejected ideas are as useful as accepted ones: they stop us from retrying the same thing blindly.
- **Same conditions every time:** same book, time control and hash for every test in v3a, so results can be compared.
- **The base moves forward:** each test is against the current best build, not against the build from the start of v3.
- **Do not stop by hand:** stopping when the Elo looks good breaks the statistics. Let the LLR decide. A test may be cancelled only for a bug (crash, illegal move, wrong build), and then it is started again from zero.

## 5. How Kestrel does it today

`scripts/engine-match.sh` is a short optional strength check, not part of `check-all.sh` or CI. Today it:

- looks for `fastchess` on PATH, falls back to `cutechess-cli`, and exits 0 with a message if neither is installed;
- builds Kestrel in release mode and uses `engine/target/release/kestrel` (or `kestrel.exe`) as the engine under test;
- picks the opponent from `OLD=<path>` (an older Kestrel build) or `STOCKFISH=<path>` limited with `UCI_LimitStrength` to `ELO` (default 1500), and exits 0 with a message if neither is set;
- plays `GAMES` games (default 20) as `(GAMES+1)/2` rounds of 2 games with `-repeat`, at `TC` (default `10+0.1`), `option.Hash=16`, `CONCURRENCY` (default 1);
- uses an optional `BOOK` (EPD or PGN, random order).

It has no SPRT, no PGN output, no `-recover`, no stored builds and no record of results.

### What the SPRT mode must add

A new mode, switched on by `SPRT=1`, with everything above unchanged when `SPRT` is not set:

- `SPRT=1` requires fastchess (cutechess-cli is not supported in this mode) and exits with a clear message if it is missing.
- `OLD=<path>` and `NEW=<path>` name the two binaries. If `NEW` is not given, the script builds the current tree, copies the binary to `builds/kestrel-<short-hash>` and uses that copy. `OLD` is required.
- `ELO0` and `ELO1` set the bounds, defaulting to `0` and `10` (gainer). A non-regression run is `ELO0=-10 ELO1=0`.
- `BOOK` defaults to the UHO book path (for example `tools/UHO_Lichess_4852_v1.epd`) and the script stops if the file does not exist; the book must be EPD.
- `TC` defaults to `8+0.08` in this mode (the old default `10+0.1` stays for the normal mode).
- `CONCURRENCY` defaults to cores minus one in this mode (detected with `nproc`, falling back to 1).
- `ROUNDS` as a safety cap, default 20000.
- Adds `-sprt ... alpha=0.05 beta=0.05 model=normalized`, `-report penta=true`, `-pgnout`, `-log`, `-recover`, and runs `fastchess --compliance` on both binaries before the match.
- Writes the PGN and log under a match folder named after the two hashes, and prints the final report so it can be copied into `docs/RESULTS.md`.

## 6. What to build

- [ ] Get the UHO book `UHO_Lichess_4852_v1.epd` and decide where it lives (not committed if large; path documented).
- [ ] Add `builds/` and the match output folder to `.gitignore`.
- [ ] Add the `SPRT=1` mode to `scripts/engine-match.sh` as in section 5, keeping the current mode as is.
- [ ] Run `fastchess --compliance` on the current Kestrel build and fix anything it reports.
- [ ] Sanity run: current build against an identical copy of itself with `[-10, 0]`; it should pass non-regression (and a `[0, 10]` run should fail). This checks the setup, not the engine.
- [ ] Confirm the real report layout on that run and correct section 3 of these notes if it differs.
- [ ] Add a results table to `docs/RESULTS.md` with the columns listed in section 4.

## 7. Sources

- Chess Programming Wiki, Match Statistics: https://www.chessprogramming.org/Match_Statistics (read: Elo from score, LOS, trinomial vs pentanomial, approximate LLR)
- Chess Programming Wiki, Sequential Probability Ratio Test: https://www.chessprogramming.org/Sequential_Probability_Ratio_Test (read: hypotheses, alpha/beta, LLR definition; the fetched page had no formulas for bounds or LLR, those come from standard SPRT theory and the Match Statistics page)
- Engine testing guide, SPRT chapter: https://dannyhammer.github.io/engine-testing-guide/sprt.html (read: bounds, example fastchess command, result colours). Neighbouring chapters, not read in depth: https://dannyhammer.github.io/engine-testing-guide/strength-testing.html and https://dannyhammer.github.io/engine-testing-guide/openbench.html
- Fishtest wiki, Running fastchess: https://official-stockfish.github.io/docs/fishtest-wiki/Running-Fastchess.html (read: fishtest-like options, UHO book with random order, `-report penta=true`, `-pgnout`, `-recover`)
- fastchess README: https://github.com/Disservin/fastchess (read: overview, `--compliance` invocation, report fields)
- fastchess manual: https://github.com/Disservin/fastchess/blob/master/man.md (read: exact spelling of `-sprt`, `-openings`, `-repeat`, `-games`, `-rounds`, `-concurrency`, `-pgnout`, `-recover`, `-report`, `-ratinginterval`, `-log`, `-srand`)
- Project context: `docs/research/0-approach.md` section 1, `scripts/engine-match.sh`
