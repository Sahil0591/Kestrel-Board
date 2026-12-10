# v3 step 5: speed in the browser

Reading plan step 5 of the v3 roadmap: how the NNUE evaluation runs fast in WebAssembly (SIMD), and what threads would need. Nothing in the code is changed by this step.

Everything below is summarised in our own words.

## What was read

| Source | Read | Notes |
|---|---|---|
| V8, "Fast, parallel applications with WebAssembly SIMD" (https://v8.dev/features/simd) | yes | |
| Rust `core::arch::wasm32` (https://doc.rust-lang.org/core/arch/wasm32/index.html) | yes | The intrinsic list and the note on feature detection. |
| Chess Programming Wiki, "Lazy SMP" | yes | |
| Stockfish trainer documentation, `docs/nnue.md`, SIMD sections | yes | Written for AVX2; the ideas carry over to 128-bit vectors. |

## 1. WebAssembly SIMD

- **What it is:** a 128-bit vector type, `v128`, and instructions over it viewed as lanes: 16 x `i8`, 8 x `i16`, 4 x `i32`, and so on. It runs in Chrome from version 91, Firefox from 89, and Safari from 16.4, so every current desktop and mobile browser has it.
- **The operations NNUE needs:** `i16x8_add` and `i16x8_sub` (accumulator updates, 8 lanes at a time, so 16 instructions per column of 128), `i16x8_max` / `i16x8_min` with a splat of 0 and `QA` (the clamp), `i16x8_mul` (the `v * w` step, which fits in 16 bits) and `i32x4_dot_i16x8` (multiply eight pairs and add neighbours into four 32-bit sums, the widening dot product for SCReLU).
- **No runtime detection:** unlike x86, WebAssembly has no CPUID; a module is either compiled with `simd128` or not, and a SIMD module fails to load in an engine without SIMD support. The usual answer is two builds and a feature check in JavaScript. For Kestrel, every browser it targets has had SIMD for several years, so the plan is **one SIMD build** with a clear error message if it fails to compile, and a scalar build only if someone actually needs one.
- **Enabling it in Rust:** per function with `#[target_feature(enable = "simd128")]`, or for the whole crate with `-C target-feature=+simd128` (in `RUSTFLAGS` or a target-specific `.cargo/config.toml` entry). The standard library is not rebuilt with it, which does not matter here: only the NNUE loops need it.
- **Matching results:** the scalar code and every SIMD path must give bit-identical evaluations. That holds by construction: they do the same integer operations, and the order of the `i32` sums does not matter because integer addition is exact as long as nothing overflows, which section 4 of the step 4 notes rules out. A test still compares them on many positions.

## 2. Native SIMD

The same loops with AVX2 (`core::arch::x86_64`, 16 `i16` lanes: `_mm256_add_epi16`, `_mm256_sub_epi16`, `_mm256_max_epi16`, `_mm256_min_epi16`, `_mm256_mullo_epi16`, `_mm256_madd_epi16`) for the match builds, chosen at runtime with `is_x86_feature_detected!` or at compile time with `target-cpu`, and NEON (`core::arch::aarch64`) for ARM machines. A scalar fallback stays for everything else. The compiler already auto-vectorises simple `i16` loops quite well; the explicit SIMD paths are kept only where a benchmark shows they are faster.

## 3. Threads: Lazy SMP

- **The idea:** several threads search the same root position at the same time and share only the transposition table. They do not coordinate; they help each other because each one finds entries in the table that another has already stored. Varying the depth or the root move order between threads helps them spread out.
- **Requirements:** a transposition table that tolerates simultaneous writes without locks (entries verified with a key check, or written so a torn entry is detected), and per-thread search stacks, histories and killers.
- **Reported scaling:** good up to 8 cores and beyond in playing strength, even though time to reach a given depth improves less than with older parallel methods. Stockfish has used it since 2016.
- **In the browser:** Web Workers only share memory through `SharedArrayBuffer`, which browsers only allow on cross-origin isolated pages, which on Vercel means the `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` headers. Those headers block cross-origin resources that do not opt in, and could break the Lichess stream or the Stockfish loading. WebAssembly threads also need the shared-memory and atomics features compiled in.
- **Decision:** threads are the very last step of v3b, only if the owner approves turning on COOP/COEP on Vercel, and only if Live mode and both engines still load with the headers on. SIMD comes first because it helps every browser with no deployment change.

## 4. What this means for v3b

1. The NNUE inner loops are written as small functions over `&[i16]` slices with a scalar version first (the reference) and then `simd128`, AVX2 and NEON versions behind `cfg` and target-feature checks.
2. `web/` builds `kestrel.wasm` with `simd128` on (done: `engine/.cargo/config.toml`; depth 12 in Review went from 553 to 318 ms per position on average), and `npm test` keeps checking it against the native bench, which now also checks that the SIMD and scalar evaluations match.
3. After NNUE lands, `scripts/analysis-timing.mjs` is run again (with no match running) and `ANALYSIS_DEPTH` is set so the average stays under about 400 ms per position.
