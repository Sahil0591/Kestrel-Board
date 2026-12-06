#!/usr/bin/env bash
# Generates self-play training data with `kestrel datagen` on all cores but one, then
# converts and shuffles it for bullet (docs/ML_PIPELINE.md, section 3).
#
#   GAMES=<per process> NODES=5000 SEED=<first seed> bash scripts/datagen.sh [OUT_DIR]
#
# Default OUT_DIR data/selfplay. Each process writes OUT_DIR/part<seed>.txt with its own seed,
# so runs with different SEED values can be added to the same folder. Needs bullet's
# utilities in tools/bullet (see scripts/make-dataset.sh). STEPS="play convert shuffle"
# picks steps. Writes OUT_DIR/selfplay.bin (shuffled) and deletes the text.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

OUT="${1:-data/selfplay}"
GAMES="${GAMES:-1000}"
NODES="${NODES:-5000}"
SEED="${SEED:-1}"
PROCS="${PROCS:-$(($(nproc) - 1))}"
STEPS="${STEPS:-play convert shuffle}"
MEM_MB="${MEM_MB:-6000}"
UTILS="tools/bullet/target/release/bullet-utils"
[ -x "$UTILS" ] || UTILS="$UTILS.exe"
KESTREL="engine/target/release/kestrel"
[ -x "$KESTREL" ] || KESTREL="$KESTREL.exe"
mkdir -p "$OUT"

if [[ " $STEPS " == *" play "* ]]; then
  (cd engine && cargo build --release --quiet)
  pids=()
  for i in $(seq 0 $((PROCS - 1))); do
    s=$((SEED + i))
    "$KESTREL" datagen "$OUT/part$s.txt" "$GAMES" "$NODES" "$s" 2> "$OUT/part$s.log" &
    pids+=($!)
  done
  for p in "${pids[@]}"; do wait "$p"; done
  tail -qn1 "$OUT"/part*.log
fi

if [[ " $STEPS " == *" convert "* ]]; then
  cat "$OUT"/part*.txt > "$OUT/selfplay.txt"
  "$UTILS" convert --from text --input "$OUT/selfplay.txt" --output "$OUT/selfplay.unshuffled.bin"
  rm "$OUT/selfplay.txt"
fi

if [[ " $STEPS " == *" shuffle "* ]]; then
  "$UTILS" shuffle --input "$OUT/selfplay.unshuffled.bin" --output "$OUT/selfplay.bin" --mem-used-mb "$MEM_MB"
  rm "$OUT/selfplay.unshuffled.bin"
fi

ls -l "$OUT"
