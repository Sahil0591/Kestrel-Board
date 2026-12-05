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
#
# SPRT mode (fastchess only), the standard for every v3 engine change (docs/TESTING.md):
#   SPRT=1 OLD=builds/kestrel-<old> [NEW=builds/kestrel-<new>] bash scripts/engine-match.sh
# NEW defaults to the current tree, built and kept by scripts/save-build.sh.
# Settings: ELO0 and ELO1 (default 0 and 10, a gainer; non-regression is ELO0=-10 ELO1=0),
#   BOOK (default tools/UHO_Lichess_4852_v1.epd), TC (default 8+0.08), CONCURRENCY
#   (default cores minus one), ROUNDS (safety cap on game pairs, default 15000).
# Runs fastchess --compliance on both engines first, then the SPRT at Hash=16 with the
# book in random order and paired colours. The PGN, log and the full output go to
# builds/matches/<new>-vs-<old>-<time>/; the final report is printed for docs/RESULTS.md.
# RESUME=builds/matches/<folder> continues an interrupted SPRT from its saved
# config.json (fastchess keeps the games and statistics played so far).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Absolute path in the form the match runner understands: on Windows (Git Bash) a
# native path such as D:\Sahil\kestrel.exe, since fastchess cannot start a relative
# Unix-style path there.
native_path() {
  local abs
  abs="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -w "$abs"
  else
    echo "$abs"
  fi
}

# fastchess installed with winget is on PATH as fast-chess.
fastchess_cmd=""
for c in "${FASTCHESS:-}" fastchess fast-chess; do
  if [ -n "$c" ] && command -v "$c" >/dev/null 2>&1; then
    fastchess_cmd="$c"
    break
  fi
done

if [ -n "${RESUME:-}" ]; then
  if [ -z "$fastchess_cmd" ] || [ ! -f "$RESUME/config.json" ]; then
    echo "engine-match: RESUME needs fastchess and $RESUME/config.json." >&2
    exit 1
  fi
  echo "engine-match: resuming $RESUME" | tee -a "$RESUME/output.txt"
  "$fastchess_cmd" -config "file=$(native_path "$RESUME")/config.json" \
    "outname=$(native_path "$RESUME")/config.json" 2>&1 | tee -a "$RESUME/output.txt"
  exit "${PIPESTATUS[0]}"
fi

if [ "${SPRT:-}" = 1 ]; then
  if [ -z "$fastchess_cmd" ]; then
    echo "engine-match: SPRT mode needs fastchess (https://github.com/Disservin/fastchess)." >&2
    exit 1
  fi
  if [ -z "${OLD:-}" ] || [ ! -f "$OLD" ]; then
    echo "engine-match: SPRT mode needs OLD=path/to/old/kestrel (an existing file)." >&2
    exit 1
  fi
  new="${NEW:-}"
  if [ -z "$new" ]; then
    new="$(bash scripts/save-build.sh)"
  fi
  if [ ! -f "$new" ]; then
    echo "engine-match: NEW=$new does not exist." >&2
    exit 1
  fi
  book="${BOOK:-tools/UHO_Lichess_4852_v1.epd}"
  if [ ! -f "$book" ]; then
    echo "engine-match: opening book $book not found (see docs/TESTING.md)." >&2
    exit 1
  fi
  elo0="${ELO0:-0}"
  elo1="${ELO1:-10}"
  tc="${TC:-8+0.08}"
  cores="$(nproc 2>/dev/null || echo 2)"
  concurrency="${CONCURRENCY:-$((cores > 1 ? cores - 1 : 1))}"
  rounds="${ROUNDS:-15000}"

  name_of() { basename "$1" .exe; }
  new_name="$(name_of "$new")"
  old_name="$(name_of "$OLD")"
  out="builds/matches/${new_name#kestrel-}-vs-${old_name#kestrel-}-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$out"

  for engine in "$new" "$OLD"; do
    if ! "$fastchess_cmd" --compliance "$(native_path "$engine")" >"$out/compliance-$(name_of "$engine").txt" 2>&1; then
      echo "engine-match: $engine failed the UCI compliance check:" >&2
      cat "$out/compliance-$(name_of "$engine").txt" >&2
      exit 1
    fi
  done

  echo "engine-match: SPRT [$elo0, $elo1] $new_name vs $old_name, $tc, book $book," \
    "concurrency $concurrency, output $out"
  "$fastchess_cmd" \
    -engine "cmd=$(native_path "$new")" "name=$new_name" \
    -engine "cmd=$(native_path "$OLD")" "name=$old_name" \
    -each proto=uci "tc=$tc" option.Hash=16 \
    -openings "file=$(native_path "$book")" format=epd order=random \
    -games 2 -repeat -rounds "$rounds" \
    -concurrency "$concurrency" \
    -sprt "elo0=$elo0" "elo1=$elo1" alpha=0.05 beta=0.05 model=normalized \
    -report penta=true -ratinginterval 100 \
    -pgnout "file=$(native_path "$out")/games.pgn" \
    -log "file=$(native_path "$out")/fastchess.log" level=warn \
    -config "outname=$(native_path "$out")/config.json" \
    -recover 2>&1 | tee "$out/output.txt"
  exit "${PIPESTATUS[0]}"
fi

GAMES="${GAMES:-20}"
TC="${TC:-10+0.1}"
ELO="${ELO:-1500}"
CONCURRENCY="${CONCURRENCY:-1}"

runner=""
if [ -n "$fastchess_cmd" ]; then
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
[ -f "$new.exe" ] && new="$new.exe"
new="$(native_path "$new")"

opponent_args=()
if [ -n "${OLD:-}" ]; then
  opponent_args=(-engine "cmd=$(native_path "$OLD")" name=Kestrel-old)
elif [ -n "${STOCKFISH:-}" ]; then
  opponent_args=(-engine "cmd=$(native_path "$STOCKFISH")" "name=Stockfish-$ELO"
    option.UCI_LimitStrength=true "option.UCI_Elo=$ELO")
else
  echo "engine-match: set OLD=path/to/old/kestrel or STOCKFISH=path/to/stockfish."
  exit 0
fi

book_args=()
if [ -n "${BOOK:-}" ]; then
  case "$BOOK" in
    *.pgn) book_args=(-openings "file=$(native_path "$BOOK")" format=pgn order=random) ;;
    *) book_args=(-openings "file=$(native_path "$BOOK")" format=epd order=random) ;;
  esac
fi

rounds=$(((GAMES + 1) / 2))
echo "engine-match: $runner, $GAMES games at $TC"
if [ "$runner" = fastchess ]; then
  "$fastchess_cmd" -engine "cmd=$new" name=Kestrel "${opponent_args[@]}" \
    -each proto=uci "tc=$TC" option.Hash=16 \
    -rounds "$rounds" -games 2 -repeat -concurrency "$CONCURRENCY" \
    "${book_args[@]}"
else
  cutechess-cli -engine "cmd=$new" name=Kestrel "${opponent_args[@]}" \
    -each proto=uci "tc=$TC" option.Hash=16 \
    -rounds "$rounds" -games 2 -repeat -concurrency "$CONCURRENCY" \
    "${book_args[@]}"
fi
