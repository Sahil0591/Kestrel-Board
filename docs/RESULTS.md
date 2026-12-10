# Results

Every strength match of v3, kept or rejected, in the order they were played. How the matches are run: [TESTING.md](TESTING.md).

Conditions for every row unless it says otherwise: fastchess, 8+0.08, `Hash=16`, one thread, `UHO_Lichess_4852_v1.epd` in random order with colours swapped per opening, concurrency 15, SPRT `alpha = beta = 0.05` with bounds in normalized Elo. W/D/L are from the new build's point of view. Builds are named by the short hash of the commit they were built from (`builds/kestrel-<hash>`).

## Baseline rating

Kestrel against Stockfish 19 limited with `UCI_LimitStrength`, 400 games per level.

| Date | Kestrel build | Bench | vs UCI_Elo | Games | W / D / L | Score | Elo diff +/- | Estimate |
|---|---|---|---|---|---|---|---|---|
| 2026-12-02 | v2 (`02e172e`) | 14124800 | 1500 | 400 | 387 / 1 / 12 | 96.9% | +597 +/- 106 | |
| 2026-12-02 | v2 (`02e172e`) | 14124800 | 1800 | 400 | 348 / 6 / 46 | 87.8% | +342 +/- 50 | |
| 2026-12-02 | v2 (`02e172e`) | 14124800 | 2100 | 400 | 312 / 13 / 75 | 79.6% | +237 +/- 41 | **about 2340** |
| 2026-12-05 | v2 (`02e172e`) | 14124800 | 2100 | 400 | 311 / 17 / 72 | 79.9% | +239 +/- 40 | |
| 2026-12-05 | v2 (`02e172e`) | 14124800 | 2400 | 400 | 220 / 37 / 143 | 59.6% | +68 +/- 31 | **about 2470** |
| 2026-12-05 | v2 (`02e172e`) | 14124800 | 2700 | 400 | 88 / 40 / 272 | 27.0% | -173 +/- 35 | |
| 2026-12-06 | v3a (`1f5590d`) | 1386036 | 2100 | 400 | 340 / 11 / 49 | 86.4% | +321 +/- 51 | |
| 2026-12-06 | v3a (`1f5590d`) | 1386036 | 2400 | 400 | 259 / 30 / 111 | 68.5% | +135 +/- 33 | |
| 2026-12-06 | v3a (`1f5590d`) | 1386036 | 2700 | 400 | 134 / 58 / 208 | 40.8% | -65 +/- 30 | **about 2635** |

The v2 estimate comes from the 2100 match, the closest one: lopsided scores like 97% say little about the size of the gap. Kestrel is already well above the levels the plan guessed, so the repeat at the end of v3a also plays `UCI_Elo` 2400 and 2700 (for both v2 and the new build), giving matches near 50%. At about 2340, the SPRT bounds stay at `[0, 10]` and `[-10, 0]` (they tighten above about 2500).

At the end of v3a both builds played 2100, 2400 and 2700, one after the other. Each estimate again comes from the match closest to 50%, so v2 now reads about 2470 (its 2400 match) instead of 2340: Stockfish's limited levels are not evenly spaced at this time control, and the 2100 match alone underrated it. The fair comparison is level by level, where v3a scores +82, +67 and +108 Elo more than v2 against the same opponents, so v3a's search is worth roughly 70 to 110 Elo at 8+0.08. Kestrel is now above about 2500, so the SPRT bounds tighten to `[0, 5]` and `[-5, 0]` from v3b on (TESTING.md).

## SPRT matches

| Date | Change | New (bench) | Old (bench) | Bounds | Games | W / D / L | Elo +/- | nElo +/- | LLR | Result |
|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-02 | Keep the TT move at fail-low nodes (review fix 1) | `5f893a1` (11520015) | v2 `02e172e` (14124800) | [0, 10] | 950 | 389 / 268 / 293 | +35.2 +/- 18.2 | +43.0 +/- 22.1 | 2.97 | passed |
| 2026-12-03 | Never reduce killer moves in LMR (review fix 2) | `dd73154` (13101741) | `5f893a1` (11520015) | [0, 10] | 12440 | 4348 / 3965 / 4127 | +6.2 +/- 4.8 | +7.9 +/- 6.1 | 2.97 | passed |
| 2026-12-03 | Keep the previous best root move first (review fix 3) | `ce8f8b8` (13101741) | `dd73154` (13101741) | [0, 10] | 7352 | 2569 / 2364 / 2419 | +7.1 +/- 5.7 | +9.9 +/- 7.9 | 2.96 | passed |
| 2026-12-03 | Twofold repetition inside the tree, threefold across the root (review fix 4) | `49deb37` (13101741) | `ce8f8b8` (13101741) | [0, 10] | 1844 | 622 / 545 / 677 | -10.4 +/- 11.5 | -14.4 +/- 15.9 | -2.95 | rejected |
| 2026-12-04 | Rare fifty-move, null move and killer cases (review fix 5) | `b9d3cae` (13101741) | `ce8f8b8` (13101741) | [-10, 0] | 19848 | 6618 / 6314 / 6916 | -5.2 +/- 3.7 | -6.8 +/- 4.8 | -2.96 | failed |
| 2026-12-04 | Fix 5 variation: only the two fifty-move fixes | `3c93b2e` (13101741) | `ce8f8b8` (13101741) | [-10, 0] | 5564 | 1828 / 1775 / 1961 | -8.3 +/- 6.7 | -11.4 +/- 9.1 | -2.94 | rejected |
| 2026-12-04 | Aspiration windows | `2a69fa0` (12586598) | `ce8f8b8` (13101741) | [0, 10] | 7812 | 2773 / 2433 / 2606 | +7.4 +/- 6.0 | +9.6 +/- 7.7 | 2.98 | passed |
| 2026-12-04 | Reverse futility pruning | `0de6a2e` (3603764) | `2a69fa0` (12586598) | [0, 10] | 496 | 214 / 158 / 124 | +63.8 +/- 24.1 | +82.8 +/- 30.6 | 2.95 | passed |
| 2026-12-05 | Futility pruning | `1f3367a` (2802476) | `0de6a2e` (3603764) | [0, 10] | 1084 | 402 / 370 / 312 | +28.9 +/- 15.6 | +38.5 +/- 20.7 | 2.96 | passed |
| 2026-12-05 | Late move pruning | `58b7de4` (1922147) | `1f3367a` (2802476) | [0, 10] | 968 | 380 / 301 / 287 | +33.5 +/- 17.2 | +42.9 +/- 21.9 | 2.97 | passed |
| 2026-12-05 | Static exchange evaluation | `56eb28b` (980574) | `58b7de4` (1922147) | [0, 10] | 2288 | 852 / 692 / 744 | +16.4 +/- 11.3 | +20.7 +/- 14.2 | 2.96 | passed |
| 2026-12-05 | History gravity | `3a35bbb` (899002) | `56eb28b` (980574) | [0, 10] | 1044 | 392 / 353 / 299 | +31.0 +/- 16.4 | +40.2 +/- 21.1 | 2.97 | passed |
| 2026-12-05 | Capture history (history / 16, capped at 1024) | `04529b1` (1072766) | `3a35bbb` (899002) | [0, 10] | 3484 | 1132 / 1179 / 1173 | -4.1 +/- 9.0 | -5.3 +/- 11.5 | -2.96 | failed |
| 2026-12-05 | Capture history variation (history / 4, capped at 4096) | `3d79e98` (1051924) | `3a35bbb` (899002) | [0, 10] | 1642 | 523 / 532 / 587 | -13.6 +/- 13.3 | -17.2 +/- 16.8 | -3.01 | rejected |
| 2026-12-05 | Continuation history (one-ply and two-ply, with the LMR history adjustment) | `98ee630` (1064601) | `3a35bbb` (899002) | [0, 10] | 8100 | 2700 / 2709 / 2691 | +0.4 +/- 5.8 | +0.5 +/- 7.6 | -3.02 | failed |
| 2026-12-05 | Continuation history variation (ordering only, no LMR history adjustment) | `6eb7d74` (1010470) | `3a35bbb` (899002) | [0, 10] | 2256 | 717 / 766 / 773 | -8.6 +/- 11.4 | -10.9 +/- 14.3 | -2.96 | rejected |
| 2026-12-05 | Time management (stability and score-drop scaling, no new iteration after half the target) | `f5dfe6b` (899002) | `3a35bbb` (899002) | [0, 10] | 656 | 181 / 221 / 254 | -38.8 +/- 20.8 | -50.1 +/- 26.6 | -2.95 | failed |
| 2026-12-05 | Time management (variation: no new iteration after the scaled target) | `e3fabc5` (899002) | `3a35bbb` (899002) | [0, 10] | 2856 | 1009 / 946 / 901 | +13.1 +/- 9.6 | +17.6 +/- 12.7 | 2.96 | passed |
| 2026-12-05 | Singular extensions | `73a7416` (1386036) | `e3fabc5` (899002) | [0, 10] | 816 | 305 / 292 / 219 | +36.8 +/- 17.8 | +49.5 +/- 23.8 | 2.98 | passed |
| 2026-12-06 | NNUE network 1 in place of the hand-crafted evaluation (v3b) | `82972e6` (1217603) | v3a `1f5590d` (1386036) | [0, 5] | 336 | 288 / 15 / 33 | +345.2 +/- 51.6 | +456.8 +/- 37.2 | 2.95 | passed |
| 2026-12-06 | Network 1b: network 1 trained for 120 superbatches instead of 40 | `e7aa33d` (1179446) | `82972e6` (1217603) | [0, 5] | 6018 | 2009 / 2183 / 1826 | +10.6 +/- 6.4 | +14.5 +/- 8.8 | 2.98 | passed |
| 2026-12-06 | Network 2: 8 output buckets by piece count, same data, 120 superbatches | `5a1b176` (1548251) | `e7aa33d` (1179446) | [0, 5] | 2956 | 896 / 1032 / 1028 | -15.5 +/- 9.0 | -21.6 +/- 12.5 | -2.95 | failed |
| 2026-12-06 | Network 2 variation: 4 output buckets | `8299dc3` (1270915) | `e7aa33d` (1179446) | [0, 5] | 2444 | 710 / 883 / 851 | -20.1 +/- 10.3 | -27.0 +/- 13.8 | -2.97 | rejected |
| 2026-12-06 | Network 3: network 1b's recipe on the Lichess positions plus 50.6 million self-play positions | `ecdd563` (1386687) | `e7aa33d` (1179446) | [0, 5] | 1174 | 431 / 464 / 279 | +45.2 +/- 13.8 | +66.0 +/- 19.9 | 2.97 | passed |
| 2026-12-07 | Network 4: network 3's recipe with 100.8 million self-play positions (50.2 million more, from network 3's games) | `0943cd9` (1437178) | `ecdd563` (1386687) | [0, 5] | 4838 | 1624 / 1766 / 1448 | +12.6 +/- 7.2 | +17.2 +/- 9.8 | 2.94 | passed |
| 2026-12-07 | Network 4b: self-play positions only (100.8 million), 80 superbatches, wdl 0.3 | `0409409` (1011453) | `0943cd9` (1437178) | [0, 5] | 1934 | 745 / 613 / 576 | +30.4 +/- 12.0 | +39.6 +/- 15.5 | 2.95 | passed |
| 2026-12-07 | Network 5: 256 hidden neurons, network 4b's data and recipe | `417f3c0` (1210590) | `0409409` (1011453) | [0, 5] | 1296 | 488 / 477 / 331 | +42.3 +/- 13.5 | +60.0 +/- 18.9 | 2.96 | passed |
| 2026-12-07 | Network 6: 4 king buckets (contract version 3), network 4b's data and recipe | `c453045` (1101095) | `0409409` (1011453) | [0, 5] | 3140 | 1014 / 975 / 1151 | -15.2 +/- 9.2 | -20.2 +/- 12.2 | -2.94 | failed |
| 2026-12-08 | No reverse futility pruning with only pawns and king to move (non-regression) | `c79f69a` (1201822) | `417f3c0` (1210590) | [-5, 0] | 30000 | 8898 / 12057 / 9045 | -1.7 +/- 2.4 | -2.8 +/- 3.9 | -0.31 | inconclusive, not kept |
| 2026-12-08 | Network 8: network 5's recipe on all 137.6 million self-play positions | `35bb232` (977556) | `c79f69a` (1201822) | [0, 5] | 2296 | 809 / 838 / 649 | +24.3 +/- 10.2 | +34.0 +/- 14.2 | 2.96 | passed |
| 2026-12-08 | Network 8b: network 8 trained for 120 superbatches instead of 80 | `2b65aef` (1021892) | `35bb232` (977556) | [0, 5] | 13846 | 4441 / 5177 / 4228 | +5.4 +/- 4.1 | +7.7 +/- 5.8 | 2.95 | passed, not merged |
| 2026-12-09 | No reverse futility pruning with a lone king to move (non-regression; variation of the pawns and king guard) | `9b99096` (1184737) | `417f3c0` (1210590) | [-5, 0] | 30000 | 8832 / 12230 / 8938 | -1.2 +/- 2.5 | -2.0 +/- 3.9 | 0.66 | inconclusive |
| 2026-12-10 | Network 8b with the lone-king guard on network 8's search (confirmation of the merge) | `9793e35` (970682) | `bbccda0` (890718) | [0, 5] | 9418 | 2881 / 3560 / 2977 | -3.5 +/- 4.9 | -5.1 +/- 7.0 | -2.95 | failed |

Review fix 4 has no parameter to vary, so its one failure rejects it: search keeps scoring any earlier occurrence of a position as a draw. The later builds had been made on top of it, so they were rebuilt without it (new hashes, same benches) and their SPRTs restarted from zero.

Review fix 5 bundled three changes; clearing the killers at the start of each search is the one that touches every move, so its variation keeps only the two fifty-move fixes (`3c93b2e`), and the upgrades were rebuilt on top of that variation. The variation failed too, so fix 5 is rejected: its bench speed was about 3% lower than fix 3's (7.03 against 7.27 million nodes per second, same node count), more than two rare-case fixes are worth at this time control. The upgrades were rebuilt once more, directly on fix 3.

Capture history failed with its history term too small to change which victim is taken first, and its variation, four times stronger, did worse, so it is rejected; continuation history, time management and singular extensions were rebuilt on history gravity without it.

Continuation history gained nothing with the history-adjusted late move reductions (+0.4 Elo in 8100 games), and its variation, which kept only the move ordering term, did worse, so it is rejected; time management and singular extensions were rebuilt on history gravity again, with neither capture nor continuation history.

Time management first stopped starting iterations once half of its scaled target was gone. It used the same time per move and reached the same depth as the build without it in every phase of the game, yet lost steadily: the plain rule lets an iteration that starts before the target run on toward the hard limit, which gives extra time to exactly the positions where the tree grows, and stopping at half the target removed that. Its variation starts iterations until the whole scaled target is gone, keeping the stability and score-drop scaling, and passed.

NNUE network 1 (`(768 -> 128)x2 -> 1`, trained on 253 million positions from the Lichess evaluation database, `docs/ML_PIPELINE.md`) is the first v3b match and the first with the tighter `[0, 5]` bounds. It passed after 336 games despite searching about 20% fewer nodes per second than the hand-crafted evaluation: 121 of 168 game pairs were won twice and only one pair was lost (`Ptnml [0, 1, 32, 14, 121]`). Every game ended normally, nearly all by checkmate, with no time losses, crashes or illegal moves. The Elo size is only a rough figure at this sample size, and an unbalanced book exaggerates large differences; the baseline match at the end of v3b gives the rating. Network 1b, the same network and data trained three times as long (validation loss 0.006400 against 0.006448), then gained about 10 Elo more.

Output buckets (network 2: a separate output layer for each range of piece counts, contract version 2) are rejected. With 8 buckets the network fit the validation positions better than network 1b (loss 0.006305 against 0.006400), and better in every piece-count range, and the engine matched the reference on 400 of 400 positions, yet it lost about 15 Elo; its variation with 4 buckets (loss 0.006348) lost about 20. The bucketed networks' evaluations differ from network 1b's by 18 to 45 cp on average, so the Lichess validation set, Stockfish's evaluations of positions from human games, does not predict playing strength well at this point. The code is kept on the local branch `exp/output-buckets` (`8299dc3`) to retry once self-play data is in the training mix.

Network 3 adds Kestrel's own games to the training data: 50.6 million positions from 500,000 self-play games at 5,000 nodes a move, shuffled into the 253 million Lichess positions, otherwise trained exactly like network 1b. Its loss on the Lichess validation set was slightly worse (0.006428 against 0.006400), yet it won by about 45 Elo, the clearest sign yet that the positions Kestrel meets in play matter more than a better fit to Stockfish's evaluations of human games.

Network 4 doubles the self-play share: network 3 played 50.2 million more positions in two runs, and the same recipe on all 354 million positions gained about 13 Elo over network 3, a smaller step than the first 50 million gave.

Network 4b drops the Lichess positions altogether: trained only on the 100.8 million self-play positions, for 80 superbatches and with 30% of each target taken from the game's result (which the Lichess positions lack), it beat network 4 by about 30 Elo. From here on every network is trained on self-play data alone.

Network 5 doubles the hidden layer to 256 on network 4b's recipe and gained about 42 Elo, although it searches about 10% fewer nodes a second. In WebAssembly it is slower still (755 ms a position on average at depth 12 against 359 ms for network 4b), so Kestrel's `ANALYSIS_DEPTH` drops from 12 to 11 (284 ms).

Network 6 adds 4 king buckets (contract version 3: one set of input weights per bucket of the own king's square) on network 4b's recipe and lost about 15 Elo. Its variation is network 6c, 160 superbatches at 256 hidden neurons, still to be played.

With network 6c the search missed the mate in two of the contract test `finds_mate_in_two` (7k/8/8/8/8/8/R7/1R4K1 w) until depth 7: after the quiet rook move the defender has a lone king, the network rates the position only about +4 pawns for White, and reverse futility pruning returned that static eval at the lone king's node. The guard that skips reverse futility pruning when the side to move has only pawns and king (`c79f69a`) ran to the 30,000-game cap without a verdict, at -1.7 +/- 2.4 Elo, so it is not kept; a narrower guard (a lone king only) is queued as its variation.

Network 8 is network 5's design and recipe on all three self-play rounds (137.6 million positions, the last 36.9 million from network 5's own games) and gained about 24 Elo. Both builds in its match carried the reverse futility guard, which is not kept, so the commit on `v3-nnue` is the same network on network 5's search (bench 890718).

Network 8b trains network 8 for 120 superbatches instead of 80 and passed against it by about 5 Elo, with both builds carrying the pawns and king guard. On network 8's search without a guard it fails the contract test `finds_mate_in_three` (7k/8/8/8/8/8/R7/R5K1 w, scored +10 pawns instead of mate in three), the lone-king case again. The narrower guard (reverse futility pruning skipped only with a lone king to move) also ran to the 30,000-game cap without a verdict, at -1.2 +/- 2.5 Elo. The build that would have been merged, network 8b with that guard on network 8's search, then failed against network 8 itself at -3.5 +/- 4.9, so network 8b's gain was too small to survive the change of search, and neither network 8b nor the guard is kept. Network 8 stays the best network.

Result words: **passed** (gainer accepted, or non-regression accepted), **failed** (rejected), **rejected** (failed, and its one parameter variation failed too, so the idea is dropped).
