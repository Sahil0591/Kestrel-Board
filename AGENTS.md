# Agent and contributor rules

These rules apply to every change in this repository, whether made by a person or an AI agent. Read this file before starting work.

## Names

- Project and web app: **Kestrel Board** (page title "Kestrel Board").
- Repository: `Kestrel-Board`. Live site: https://kestrelboard.vercel.app (Vercel, deploys from `main`).
- Chess engine: **Kestrel**, Rust crate `kestrel-engine` in `engine/`, binary `kestrel`, UCI `id name Kestrel`.

## Commands

| What | Command |
|---|---|
| Enable git hooks (once per clone) | `bash scripts/setup-hooks.sh` |
| Run every check and test suite | `bash scripts/check-all.sh` |
| Web dev server | `cd web && npm run dev` (copies Stockfish and builds Kestrel to WebAssembly into `web/public/engine/` first; needs Rust with the `wasm32-unknown-unknown` target) |
| Web checks | `cd web && npm run lint && npm run typecheck && npm test && npm run build` (`npm test` builds `kestrel.wasm` first and checks it against the native bench) |
| Engine checks | `cd engine && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` |
| Engine bench (node count for engine commit bodies) | `cd engine && cargo run --release -- bench` (prints `Bench: <number>`) |
| Engine strength match (optional, needs fastchess or cutechess-cli) | `OLD=path/to/old/kestrel bash scripts/engine-match.sh` or `STOCKFISH=path bash scripts/engine-match.sh` |
| Training checks | `cd training && pip install -e ".[dev]" && pytest` |

## Commits

- **Conventional style:** `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`, `ci:`, `perf:`. Optional scope: `feat(web): ...`. The type and scope are lowercase; the description starts with a capital letter and is imperative, e.g. `feat: Add live mode`, `fix(web): Handle empty PGN`. No trailing full stop, subject under 72 characters.
- **Few commits.** Commit one complete, working, tested unit of work at a time, never every small edit.
- **No co-author or attribution lines of any kind.** No `Co-authored-by:`, no "Generated with" footers, no tool or agent signatures. If a tool adds these by default, turn that off or strip them before committing.
- **Engine commits** (anything that changes search or evaluation behaviour) put the bench node count in the body as `Bench: <number>` (Stockfish convention), from `cargo run --release -- bench`.
- Only commit when every check and test passes (`bash scripts/check-all.sh`).
- Never use `--no-verify` to skip hooks.

## Writing style

- **No em-dashes anywhere in the repo** (the Unicode character U+2014): code, comments, docs, UI strings, commit messages. Use a hyphen, colon, comma or new sentence instead. `scripts/checks/no-emdash.sh` and the git hooks enforce this.

## Tests protect what must stay

- **Contract tests** live in `web/tests/contract/`, `engine/tests/contract/`, `training/tests/contract/` and `scripts/checks/`. They pin down behaviour that must not change.
- **Never delete, skip, or weaken a contract test** to make it pass. If one fails, the code is wrong. If you believe the test itself is wrong, stop and ask the project owner.
- New behaviour gets new tests. Fixing a bug means first adding a test that reproduces it.
- Other unit tests may be updated when behaviour intentionally changes, with the reason in the commit body.

## Docs are updated before every commit

Before every commit, compare the docs against the actual state of the project and update them in the same commit. Never commit code with stale docs. Check at least:

- `docs/ROADMAP.md`: tick finished items, add new tasks that came up, adjust the timeline if needed.
- `README.md`: status line and current milestone, tech stack, repository layout, setup and run commands.
- `docs/ARCHITECTURE.md`: components, data flow and every Mermaid diagram still match the code (file names, modules, message flow).
- `docs/ML_PIPELINE.md`: matches any training or model code that exists.
- `docs/DESIGN.md`: matches the UI code (layout, colours, fonts, themes, piece set).
- `AGENTS.md`: any new rule, command or convention.

Docs must pass the em-dash and Mermaid checks.

## General

- No secrets, tokens or API keys in the repo.
- Hosting is static only (Vercel), no backend.
- The Chessnut piece set in `web/public/pieces/` is used unmodified; keep its `LICENSE.txt` next to it.
