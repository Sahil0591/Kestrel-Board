#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
git config core.hooksPath .githooks
echo "Git hooks enabled: core.hooksPath = $(git config core.hooksPath)"
