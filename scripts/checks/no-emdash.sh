#!/usr/bin/env bash
# Fails if any file contains the em-dash character (U+2014).
# Usage: no-emdash.sh [--staged] [file ...]
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

# Built from bytes so this script does not contain the character itself.
DASH=$'\xe2\x80\x94'

mode=tracked
files=()
for arg in "$@"; do
  case "$arg" in
    --staged) mode=staged ;;
    *) files+=("$arg") ;;
  esac
done

list=()
if [ "${#files[@]}" -gt 0 ]; then
  list=("${files[@]}")
elif [ "$mode" = staged ]; then
  while IFS= read -r f; do list+=("$f"); done < <(git diff --cached --name-only --diff-filter=ACMR)
else
  while IFS= read -r f; do list+=("$f"); done < <(git ls-files --cached --others --exclude-standard)
fi

skip() {
  case "$1" in
    package-lock.json | */package-lock.json | Cargo.lock | */Cargo.lock | *.lock) return 0 ;;
    *.png | *.jpg | *.jpeg | *.gif | *.ico | *.webp | *.woff | *.woff2 | *.ttf | *.otf | *.wasm | *.pdf | *.zip | *.gz | *.bin | *.onnx | *.pt | *.npy) return 0 ;;
  esac
  return 1
}

found=0
for f in "${list[@]}"; do
  [ -f "$f" ] || continue
  skip "$f" && continue
  # grep -I skips binary files
  if out=$(grep -I -n -F -- "$DASH" "$f" 2>/dev/null); then
    while IFS= read -r line; do
      echo "$f:${line%%:*}: contains an em-dash (U+2014); use a hyphen, colon or comma"
    done <<<"$out"
    found=1
  fi
done

if [ "$found" -ne 0 ]; then
  exit 1
fi
echo "no-emdash: ok"
