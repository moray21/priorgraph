#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/bin:$PATH"

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: node is not installed in this environment." >&2
  exit 1
fi

if [[ -f "package-lock.json" ]]; then
  npm ci
else
  npm install
fi
