# Golden rule: nothing hardcoded

Discover corpus files, scopes, scenario inputs and outputs, and workflow dependencies from Catala and the selected corpus. Read configured workflow paths and stage order from corpus metadata. Keep sample data in fixtures and any optional presentation metadata in scenario definitions. Core discovery and replay must work for corpora with no curated scenario.

## Temporary files

Use `$TMPDIR` for temporary files and directories. Never hardcode `/tmp`. If
`$TMPDIR` is unset, set it to an appropriate existing directory before
creating temporary files or running temporary-file tooling.

## Replay diagnostics

Log replay stages with structured events and carry the request ID across the
browser, frontend proxy, and Python API. Keep submitted facts, trace payloads,
and raw Catala diagnostics out of logs.
