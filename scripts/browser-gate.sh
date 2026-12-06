#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
if [[ -z "${PLAYWRIGHT_CHROME:-}" ]] && command -v google-chrome >/dev/null; then
  export PLAYWRIGHT_CHROME
  PLAYWRIGHT_CHROME="$(command -v google-chrome)"
fi
node --test tests/*.mjs
exec uv run --locked node tests/browser.cjs
