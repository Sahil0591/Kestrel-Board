#!/usr/bin/env bash
# Short strength check for the Kestrel engine. Optional: not part of check-all.sh or CI.
#
# Builds Kestrel in release mode and plays a short match with fastchess (preferred) or
# cutechess-cli, whichever is on PATH. Opponent, in order of preference:
#   OLD=path/to/kestrel        a previous Kestrel build (e.g. copied from main before a change)
#   STOCKFISH=path/to/stockfish Stockfish limited with UCI_LimitStrength (ELO, default 1500)
#
# Usage:
#   OLD=/tmp/kestrel-old bash scripts/engine-match.sh
#   STOCKFISH=$(command -v stockfish) ELO=1800 bash scripts/engine-match.sh
# Settings (environment variables): GAMES (default 20), TC (default 10+0.1),
#   BOOK (optional EPD or PGN opening file), CONCURRENCY (default 1).
#
# Exits 0 with a message when no match runner or no opponent is available.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

GAMES="${GAMES:-20}"
TC="${TC:-10+0.1}"
ELO="${ELO:-1500}"
CONCURRENCY="${CONCURRENCY:-1}"

runner=""
if command -v fastchess >/dev/null 2>&1; then
  runner=fastchess
elif command -v cutechess-cli >/dev/null 2>&1; then
  runner=cutechess-cli
else
  echo "engine-match: neither fastchess nor cutechess-cli is on PATH; nothing to do."
  echo "Install fastchess (https://github.com/Disservin/fastchess) to run matches."
  exit 0
fi

(cd engine && cargo build --release --quiet)
new="engine/target/release/kestrel"
[ -x "$new" ] || new="engine/target/release/kestrel.exe"

opponent_args=()
if [ -n "${OLD:-}" ]; then
  opponent_args=(-engine "cmd=$OLD" name=Kestrel-old)
elif [ -n "${STOCKFISH:-}" ]; then
  opponent_args=(-engine "cmd=$STOCKFISH" "name=Stockfish-$ELO"
    option.UCI_LimitStrength=true "option.UCI_Elo=$ELO")
else
  echo "engine-match: set OLD=path/to/old/kestrel or STOCKFISH=path/to/stockfish."
  exit 0
fi

book_args=()
if [ -n "${BOOK:-}" ]; then
  case "$BOOK" in
    *.pgn) book_args=(-openings "file=$BOOK" format=pgn order=random) ;;
    *) book_args=(-openings "file=$BOOK" format=epd order=random) ;;
  esac
fi

rounds=$(((GAMES + 1) / 2))
echo "engine-match: $runner, $GAMES games at $TC"
if [ "$runner" = fastchess ]; then
  fastchess -engine "cmd=$new" name=Kestrel "${opponent_args[@]}" \
    -each proto=uci "tc=$TC" option.Hash=16 \
    -rounds "$rounds" -games 2 -repeat -concurrency "$CONCURRENCY" \
    "${book_args[@]}"
else
  cutechess-cli -engine "cmd=$new" name=Kestrel "${opponent_args[@]}" \
    -each proto=uci "tc=$TC" option.Hash=16 \
    -rounds "$rounds" -games 2 -repeat -concurrency "$CONCURRENCY" \
    "${book_args[@]}"
fi
