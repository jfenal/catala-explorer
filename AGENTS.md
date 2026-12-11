# Catala Explorer

## Repository boundary

This repository contains the public engine, web UI, local API, and corpus-pack
contract. Use a public corpus or synthetic fixture for examples, tests, and
documentation. Keep private corpus sources, generated manifests, replay data,
internal URLs, and credentials outside this repository.

Put reusable discovery, replay, and navigation changes here. Describe
corpus-specific roots, replays, and workflow mappings through the
[corpus-pack format](docs/corpus-packs.md).

## Golden rule: nothing hardcoded

Discover corpus files, scopes, scenario inputs and outputs, and workflow dependencies from Catala and the selected corpus. Read configured workflow paths and stage order from corpus metadata. Keep sample data in fixtures and any optional presentation metadata in scenario definitions. Core discovery and replay must work for corpora with no curated scenario.

## Verification

Follow the [development setup](README.md#checks) and use the locked Python and
Node dependencies. Run `./scripts/quality-gate.sh` for Python changes and
`./scripts/browser-gate.sh` for UI, launcher, or integration changes. Use the
bundled permit pack to verify corpus discovery and Spaces navigation without
requiring a separate corpus checkout.

Run the pre-commit checks for the files you changed. Before publishing, review
the tracked tree and reachable Git history for private material. When LeakTK is
available, scan the history with `leaktk scan --kind GitRepo --leak-exit-code 1 .`.

## Temporary files

Use `$TMPDIR` for temporary files and directories. Never hardcode `/tmp`. If
`$TMPDIR` is unset, set it to an appropriate existing directory before
creating temporary files or running temporary-file tooling.

## Replay diagnostics

Log replay stages with structured events and carry the request ID across the
browser, frontend proxy, and Python API. Keep submitted facts, trace payloads,
and raw Catala diagnostics out of logs.
