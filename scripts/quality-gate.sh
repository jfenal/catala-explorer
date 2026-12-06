#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
uv run --locked mypy
uv run --locked basedpyright
uv run --locked coverage erase
COVERAGE_RCFILE="$PWD/pyproject.toml" uv run --locked coverage run -m unittest discover -s tests -v
uv run --locked coverage combine
uv run --locked coverage report
