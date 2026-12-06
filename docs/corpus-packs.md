# Corpus packs

A pack describes one local Catala corpus. Pass its manifest to
`./scripts/start.sh --pack /path/to/pack.json`. Repeat `--pack` to load several
packs. You can also pass `--corpus` for directories that have no pack. The
Python API reads the manifests and the browser presents their metadata.

The [permit pack](../examples/permit/pack.json) is a complete example.

## Manifest

| Field | Meaning |
| --- | --- |
| `version` | Required. Use the integer `1`. |
| `id` | Required. A unique URL identifier. Start with a lowercase ASCII letter and use only lowercase letters, digits and underscores. |
| `root` | Required. A local Catala project directory. |
| `title` | Optional name in the corpus selector. Defaults to the root directory name. |
| `sources` | Optional subdirectory of `root` to scan for Catala files. Defaults to the entire corpus. |
| `replays` | Optional array of directories that contain replay bundle files. The corpus's `examples/` directory is also scanned. |
| `workflows` | Optional array of workflow JSON files, read in order. |
| `scenario` | Optional guided graph and its executable Catala wrapper. See below. |

Resolve relative manifest paths against the manifest's directory, except
`sources`, which is relative to the corpus root. Use trusted local packs and
corpora. The manifest contains data and the engine invokes Catala locally.

## Workflow files

A workflow file contains a `spaces` array. Each space has an `id`, an
optional `label`, and an ordered `stages` array. Each stage has an `id` and
can declare a `label`, `file`, and Catala `scope`. Stage file paths are
relative to the corpus root and must name a discovered source. A stage with
both a file and scope links to Catala. A stage can also describe an external
step by leaving those fields empty. Optional `kind` and `fact_paths` fields
describe the stage and its relevant inputs.

Keep space IDs unique across a pack and stage IDs unique within a space.
Use the same file and scope in multiple spaces when they share a stage.
Restart the API to reload pack and workflow metadata.

See the [permit workflow](../examples/permit-workflow.json) for two spaces
that share a scope. **Browse corpus → Spaces** shows the authored order.

## Replay bundles

Each bundle has a corpus-relative `file`, a `scope`, and a `cases` array.
Every case supplies a `label` and a JSON `facts` object. An optional `source`
identifies the originating test. See the [permit replay bundle](../examples/permit-replays/application.json).
Reload the browser to discover edits to replay bundles.

## Guided graph

A pack can also load a curated trace projection. Specify a `scenario` object
with four fields.

- `entry` names a discovered Catala rule file relative to the corpus root.
- `fixture` points to a Catala wrapper file whose scope the engine runs.
- `scope` names the wrapper's Catala scope.
- `config` points to a scenario JSON object with `defaults`, graph `nodes`
  and a trace `projection`. The [permit corpus](../examples/permit) shows
  graph node and edge metadata, and the [US scenario](../examples/scenarios/us.json)
  shows a trace projection.
