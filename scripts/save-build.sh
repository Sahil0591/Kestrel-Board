#!/usr/bin/env bash
# Builds Kestrel in release mode and keeps the binary as builds/kestrel-<short-hash>
# (with .exe on Windows), so any two builds can be matched later. A tree with
# uncommitted changes gets a -dirty suffix; avoid testing those.
#
# Usage: bash scripts/save-build.sh        prints the path of the saved binary
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

(cd engine && cargo build --release --quiet)
# Check .exe first: Git Bash on Windows also answers to the name without it.
src="engine/target/release/kestrel"
ext=""
if [ -f "$src.exe" ]; then
  src="$src.exe"
  ext=".exe"
fi

hash="$(git rev-parse --short HEAD)"
if ! git diff --quiet HEAD -- engine; then
  hash="$hash-dirty"
fi

mkdir -p builds
dest="builds/kestrel-$hash$ext"
cp "$src" "$dest"
echo "$dest"
