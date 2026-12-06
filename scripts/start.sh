#!/usr/bin/env bash
set -euo pipefail

project_root="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
needs_frontend=true
for arg in "$@"; do
  case "$arg" in
    -h|--help) needs_frontend=false ;;
  esac
done

modules="$project_root/node_modules"
installed_lock="$modules/.package-lock.json"
if [[ "$needs_frontend" == true && (
  ! -f "$modules/@patternfly/patternfly/patternfly.min.css" ||
  ! -f "$modules/@patternfly/patternfly/patternfly-addons.css" ||
  ! -f "$modules/esbuild/package.json" ||
  ! -f "$modules/react/package.json" ||
  ! -f "$modules/react-dom/package.json" ||
  ! -f "$installed_lock" ||
  "$project_root/package-lock.json" -nt "$installed_lock" ||
  "$project_root/package.json" -nt "$installed_lock"
) ]]; then
  npm --prefix "$project_root" ci --ignore-scripts --no-audit --no-fund >&2
fi

export PYTHONPATH="$project_root${PYTHONPATH:+:$PYTHONPATH}"
if [[ -n "${PYTHON:-}" ]]; then
  exec "$PYTHON" -P -m explorer.server --replace --frontend "$@"
fi
exec uv run --project "$project_root" --locked python -P -m explorer.server --replace --frontend "$@"
