#!/usr/bin/env bash
# Rough rating of a Kestrel build: matches against Stockfish limited with
# UCI_LimitStrength at a few UCI_Elo settings (docs/TESTING.md, "Baseline").
# Optional and slow: not part of check-all.sh or CI.
#
# Usage:
#   STOCKFISH=tools/stockfish/stockfish-windows-x86-64-universal.exe \
#     [NEW=builds/kestrel-<hash>.exe] bash scripts/baseline.sh
# Settings: LEVELS (default "1500 1800 2100"), GAMES per level (default 400),
#   TC (default 8+0.08), BOOK (default tools/UHO_Lichess_4852_v1.epd),
#   CONCURRENCY (default cores minus one). NEW defaults to the current tree,
#   built and kept by scripts/save-build.sh.
# Output per level in builds/matches/baseline-<hash>-<elo>-<time>/ (games.pgn,
# fastchess.log, output.txt); each level's final report is printed.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

native_path() {
  local abs
  abs="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -w "$abs"
  else
    echo "$abs"
  fi
}

fastchess_cmd=""
for c in "${FASTCHESS:-}" fastchess fast-chess; do
  if [ -n "$c" ] && command -v "$c" >/dev/null 2>&1; then
    fastchess_cmd="$c"
    break
  fi
done
if [ -z "$fastchess_cmd" ]; then
  echo "baseline: needs fastchess (https://github.com/Disservin/fastchess)." >&2
  exit 1
fi
if [ -z "${STOCKFISH:-}" ] || [ ! -f "$STOCKFISH" ]; then
  echo "baseline: set STOCKFISH=path/to/stockfish (an existing file)." >&2
  exit 1
fi

new="${NEW:-}"
if [ -z "$new" ]; then
  new="$(bash scripts/save-build.sh)"
fi
book="${BOOK:-tools/UHO_Lichess_4852_v1.epd}"
if [ ! -f "$book" ]; then
  echo "baseline: opening book $book not found (see docs/TESTING.md)." >&2
  exit 1
fi
levels="${LEVELS:-1500 1800 2100}"
games="${GAMES:-400}"
tc="${TC:-8+0.08}"
cores="$(nproc 2>/dev/null || echo 2)"
concurrency="${CONCURRENCY:-$((cores > 1 ? cores - 1 : 1))}"
name="$(basename "$new" .exe)"

for elo in $levels; do
  out="builds/matches/baseline-${name#kestrel-}-$elo-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$out"
  echo "baseline: $name vs Stockfish UCI_Elo $elo, $games games at $tc, output $out"
  "$fastchess_cmd" \
    -engine "cmd=$(native_path "$new")" "name=$name" \
    -engine "cmd=$(native_path "$STOCKFISH")" "name=Stockfish-$elo" \
    option.UCI_LimitStrength=true "option.UCI_Elo=$elo" \
    -each proto=uci "tc=$tc" option.Hash=16 \
    -openings "file=$(native_path "$book")" format=epd order=random \
    -games 2 -repeat -rounds $(((games + 1) / 2)) \
    -concurrency "$concurrency" \
    -report penta=true -ratinginterval 100 \
    -pgnout "file=$(native_path "$out")/games.pgn" \
    -log "file=$(native_path "$out")/fastchess.log" level=warn \
    -config "outname=$(native_path "$out")/config.json" \
    -recover 2>&1 | tee "$out/output.txt" | grep -v "^Finished game\|^Started game"
done
