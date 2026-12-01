#!/usr/bin/env bash
# Contract test for .githooks/commit-msg and scripts/checks/no-emdash.sh.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

DASH=$'\xe2\x80\x94'
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail=0

# expect <good|bad> <name> <message>
expect() {
  local want="$1" name="$2" msg="$3" got
  printf '%s\n' "$msg" >"$tmp/msg"
  if bash .githooks/commit-msg "$tmp/msg" >/dev/null 2>&1; then got=good; else got=bad; fi
  if [ "$got" = "$want" ]; then
    echo "PASS  [$want] $name"
  else
    echo "FAIL  [$want expected, got $got] $name"
    fail=1
  fi
}

long="feat: A$(printf 'a%.0s' $(seq 1 70))"

expect good "simple feat" "feat: Add eval bar"
expect good "scoped fix" "fix(web): Handle empty pgn"
expect good "body present" $'chore: Scaffold monorepo, tooling and CI

Sets up hooks, CI and the web, engine and training skeletons.'
expect good "comment lines ignored" $'feat: Add x
# Please enter the commit message
# Co-authored-by: ignored'
expect bad "no type" "Add eval bar"
expect bad "uppercase type" "Feat: X"
expect bad "lowercase description" "feat: add x"
expect bad "trailing full stop" "feat: Add x."
expect bad "subject too long" "$long"
expect bad "unknown type" "wip: X"
expect bad "co-authored-by trailer" $'feat: Add x

Co-authored-by: A <a@b.c>'
expect bad "CO-AUTHORED-BY upper" $'feat: Add x

CO-AUTHORED-BY: A <a@b.c>'
expect bad "generated with footer" $'feat: Add x

Generated with Claude Code'
expect bad "em-dash in body" "feat: Add x ${DASH} y"

# no-emdash.sh
printf 'clean text\n' >"$tmp/clean.txt"
printf 'bad %s text\n' "$DASH" >"$tmp/dirty.txt"
if bash scripts/checks/no-emdash.sh "$tmp/clean.txt" >/dev/null 2>&1; then
  echo "PASS  no-emdash accepts clean file"
else
  echo "FAIL  no-emdash rejected clean file"
  fail=1
fi
if out=$(bash scripts/checks/no-emdash.sh "$tmp/dirty.txt" 2>&1); then
  echo "FAIL  no-emdash missed em-dash"
  fail=1
elif [[ "$out" == *"dirty.txt:1:"* ]]; then
  echo "PASS  no-emdash flags em-dash with file:line"
else
  echo "FAIL  no-emdash output lacks file:line: $out"
  fail=1
fi

if [ "$fail" -ne 0 ]; then
  echo "test-hooks: FAILED"
  exit 1
fi
echo "test-hooks: ok"
