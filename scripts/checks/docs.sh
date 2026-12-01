#!/usr/bin/env bash
# Checks required docs exist and every Mermaid block in markdown parses.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

missing=0
for f in README.md AGENTS.md docs/ARCHITECTURE.md docs/ML_PIPELINE.md docs/ROADMAP.md docs/DESIGN.md; do
  if [ ! -f "$f" ]; then
    echo "missing required doc: $f" >&2
    missing=1
  fi
done
[ "$missing" -eq 0 ] || exit 1

if [ ! -d scripts/node_modules ]; then
  npm ci --prefix scripts --silent --no-audit --no-fund
fi

mds=()
for f in ./*.md docs/*.md; do
  [ -f "$f" ] && mds+=("${f#./}")
done

node scripts/checks/mermaid-parse.mjs "${mds[@]}"
echo "docs: ok"
