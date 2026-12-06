#!/usr/bin/env bash
# Runs every check and test suite in the repo. Usage: bash scripts/check-all.sh
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT="$(pwd)"

failed=()

step() {
  local name="$1"
  shift
  echo
  echo "=== $name ==="
  # A plain command, not an if condition or the left of ||: bash ignores set -e there, so a
  # failing command in the middle of a step would be hidden by a passing last one.
  ( set -euo pipefail; "$@" )
  local rc=$?
  if [ "$rc" -eq 0 ]; then
    echo "--- $name: ok"
  else
    echo "--- $name: FAILED"
    failed+=("$name")
  fi
}

run_web() {
  cd "$ROOT/web"
  [ -d node_modules ] || npm ci
  npm run lint
  npm run typecheck
  npm test
  npm run build
}

run_engine() {
  cd "$ROOT/engine"
  cargo fmt --check
  cargo clippy --all-targets -- -D warnings
  cargo test
  cargo build --release --target wasm32-unknown-unknown
}

pick_python() {
  local c
  for c in python3 python; do
    if "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' >/dev/null 2>&1; then
      echo "$c"
      return 0
    fi
  done
  return 1
}

run_training() {
  cd "$ROOT/training"
  if [ ! -d .venv ]; then
    local py
    py="$(pick_python)" || { echo "no python >= 3.11 found" >&2; return 1; }
    "$py" -m venv .venv
  fi
  local vpy=.venv/bin/python
  [ -x "$vpy" ] || vpy=.venv/Scripts/python.exe
  "$vpy" -m pip install --quiet -e ".[dev]"
  "$vpy" -m pytest
  # Keeps the crates' downloads next to bullet when that cache exists (docs/ML_PIPELINE.md).
  if [ -d "$ROOT/tools/cargo-home" ]; then
    export CARGO_HOME="$ROOT/tools/cargo-home"
  fi
  cd "$ROOT/training/extract"
  cargo fmt --check
  cargo clippy --all-targets -- -D warnings
  cargo test
  # The trainer builds bullet with CUDA, so it is only checked where the toolkit is installed.
  cd "$ROOT/training/trainer"
  cargo fmt --check
  if [ -n "${CUDA_PATH:-}" ]; then
    cargo clippy --all-targets -- -D warnings
  fi
}

step "no-emdash" bash scripts/checks/no-emdash.sh
step "docs" bash scripts/checks/docs.sh
step "test-hooks" bash scripts/checks/test-hooks.sh
step "web" run_web
step "engine" run_engine
step "training" run_training

echo
if [ "${#failed[@]}" -gt 0 ]; then
  echo "check-all: FAILED: ${failed[*]}"
  exit 1
fi
echo "check-all: all checks passed"
