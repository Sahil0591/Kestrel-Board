#!/usr/bin/env bash
# Builds the training set for network 1 from the Lichess evaluation database
# (docs/ML_PIPELINE.md, section 1). The database (about 22.5 GB) is streamed, never stored.
#
#   bash scripts/make-dataset.sh [OUT_DIR]       (default data/lichess-evals)
#
# Needs curl, Rust, and bullet's utilities built in tools/bullet
# (cargo build -r --package bullet-utils). Writes OUT_DIR/train.bin and OUT_DIR/valid.bin
# (bulletformat, 32 bytes per position, shuffled) and deletes the text in between.
# STEPS="extract convert shuffle" picks steps, for example to resume after the extraction.
# MEM_MB (default 6000) caps the memory the shuffle uses.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

OUT="${1:-data/lichess-evals}"
URL="https://database.lichess.org/lichess_db_eval.jsonl.zst"
STEPS="${STEPS:-extract convert shuffle}"
MEM_MB="${MEM_MB:-6000}"
UTILS="tools/bullet/target/release/bullet-utils"
[ -x "$UTILS" ] || UTILS="$UTILS.exe"
mkdir -p "$OUT"

if [[ " $STEPS " == *" extract "* ]]; then
  (cd training/extract && cargo build --release)
  curl -sSf "$URL" | training/extract/target/release/kestrel-extract "$OUT/train.txt" "$OUT/valid.txt"
fi

if [[ " $STEPS " == *" convert "* ]]; then
  for part in train valid; do
    "$UTILS" convert --from text --input "$OUT/$part.txt" --output "$OUT/$part.unshuffled.bin"
    rm "$OUT/$part.txt"
  done
fi

if [[ " $STEPS " == *" shuffle "* ]]; then
  for part in train valid; do
    "$UTILS" shuffle --input "$OUT/$part.unshuffled.bin" --output "$OUT/$part.bin" --mem-used-mb "$MEM_MB"
    rm "$OUT/$part.unshuffled.bin"
  done
fi

ls -l "$OUT"
