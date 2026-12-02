#!/usr/bin/env bash
# Makes sure Rust with the wasm32-unknown-unknown target is available, so
# scripts/build-kestrel.mjs can build the Kestrel engine for the browser.
# Used as part of the Vercel install command (web/vercel.json): Vercel's build
# image has no Rust. Installs a minimal stable toolchain with rustup into
# ~/.cargo when cargo is missing; otherwise only adds the target.
set -euo pipefail

export PATH="$HOME/.cargo/bin:$PATH"
if ! command -v cargo >/dev/null 2>&1; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs |
    sh -s -- -y --profile minimal --default-toolchain stable --target wasm32-unknown-unknown
else
  rustup target add wasm32-unknown-unknown
fi
cargo --version
