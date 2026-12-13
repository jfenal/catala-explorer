# Catala Explorer

Explore possible paths through a Catala corpus, replay a scope, and compare the result with a pinned baseline. A local Node.js server builds and serves the React UI, which uses stock PatternFly styles. It forwards `/api/` requests to a separate Python server that runs Catala. The project uses Python 3.11 or later, Node.js, npm, uv, and Catala with Clerk. The browser has been tested with Catala 1.3.2 and Google Chrome.

## Start

Run the launcher from this directory. It syncs the locked Python environment with `uv` and installs the npm dependencies when they are missing or out of date.

```sh
./scripts/start.sh --pack examples/permit/pack.json
```

On Linux, the launcher replaces the previous Explorer instance from this checkout and starts the frontend and Python API together. Node.js serves the UI on the requested port and proxies only `/api/` traffic to the loopback API. Both servers stop when you stop the launcher. You can run it by absolute path from another directory. Relative corpus paths are resolved from your current directory.

Open the [Node.js frontend](http://127.0.0.1:8765). The launcher prints its URL. Use `./scripts/start.sh --port 8080` to choose another frontend port.

Use **Find** (Ctrl+K or Cmd+K) to search for what you want to calculate. Each result names the output, its scope, and its source file. Pick an **Answered example** to start with prepared facts.

The live answer stays above the questions. The questions follow the selected output's compiler dependency slice, plus any other facts Catala still needs to run the scope. Open **Explain** to see recorded values along the possible dependency path and inspect source rules. Branches with observed changes expand by default.

Use **Structure** and **Run** in the sidebar to switch between the scope signature and replay while keeping the same graph. With **Focus graph on output**, show the dependencies that contribute to an output or return to **Show full graph**. Drag nodes with the mouse, or turn on **Arrange** for touch and arrow-key movement. Use **Workflow** for configured stages and **Corpus tools** for graphs across scopes or files. In Run, **More tools** opens the full input form, observed execution, raw trace, comparisons, and experiments. **Add another output** widens the question set within the same scope. The URL keeps the selected mode, outputs, graph focus, case, tool, and workflow stage. Draft inputs and named baselines stay in the current browser tab.

Open a record to browse its fields or select **Missing for this run** to jump
to a field that needs a value. The input form follows the Catala schema through
records, option and variant payloads, tuples, and lists. In a list of records,
use **Add row** and **Remove**. In other lists, use **Add item** and **Remove item**.
Use **Next input to fix** to jump to the first invalid or missing value.
If Catala rejects the run, use **Go to input** to focus the field named in the
diagnostic, or open the source location to inspect the highlighted rule.
In a record table, **Paste spreadsheet rows** accepts tab-separated values
or CSV. Preview the column mapping before appending, and use **Undo paste**
or **Undo removal** to reverse the latest table operation.

Open **Input tools** to export or import a replay file. The file contains the
current inputs and identifies their corpus, source file, and scope. On import,
Explorer shows the scope before you replace its inputs. Keep the replay file
with a shareable scope link when you need someone else to reproduce a run.

After a successful run, use **Expected outputs** to add whole outputs or
individual fields to the replay file. Explorer reruns the saved inputs on
import and shows the changed paths with expected and actual values. Files
with expectations also record the source revision, working-tree state, and
Catala version. Existing input-only replay files still import.

Use the same file in CI with the matching corpus or pack:

```bash
uv run --locked python -m explorer.replay_check case.replay.json --pack pack.json
```

The checker exits with 0 when all expectations pass, 1 when an output changes,
and 2 when the file or replay cannot be evaluated. It prints changed paths.

| Built-in example | Try this |
| --- | --- |
| US Tax Code, §121 | Shorten the second spouse’s residence use to one year. The joint-return fallback opens. The example’s actual `PeriodMerge` placeholder returns an empty list, and the exclusion changes from $500,000 to $0. |
| French income tax, 2022 | Lower both pensions to €10,000. The cap’s proration branch closes and household gross income changes from €107,877 to €18,000. |

The tax examples use the sibling [catala-examples](https://github.com/CatalaLang/catala-examples) checkout. Use `--examples PATH` to point at another location. The French example needs the OCaml tools on PATH and builds its oracle in a temporary shadow project. Its first run takes longer. Temporary scenario files and compiler outputs are cleaned up when the server stops.

The [default corpus presets](examples/corpora.json) supply the initial checkouts and optional shadow-build settings. Guided examples keep trace bindings, excerpt positions, summary labels, and currency formatting in the [scenario JSON](examples/scenarios). Local corpora can be browsed and simulated without these presets.

To run the two servers independently, start the API and frontend in separate terminals.

```sh
uv run --locked python -m explorer.server --port 8766
node web/server.mjs 8765 8766
```

In the sidebar, **Corpus files** opens the source browser. Expand a file to discover its scopes. When there is workflow metadata, **Workflow** shows the ordered stages of each workflow and links to their graphs and simulations. Choose **Find a scope** or press **Ctrl+K** (**Cmd+K** on macOS) to focus search.

## Point it at another corpus

```sh
./scripts/start.sh --corpus /path/to/corpus
```

Repeat `--corpus` for several directories. The output catalog indexes declarations for fast search and opens source excerpts on demand. Catala validates signatures when you open a scope. The browser skips test sources and excludes scopes marked `#[test]` from the catalog.

Choose an answered example from the search page or from **Cases** in its scope. Guided examples use [separate JSON files](examples/scenarios) for presentation. Scope replay examples are discovered in the selected corpus's `examples/` folder and any replay directories declared by its pack. Each JSON bundle supplies a corpus-relative `file`, a Catala `scope`, and a `cases` array with a `label` and an input `facts` object for each case. Reload the page to pick up newly saved bundles.

Under **More tools → Show all inputs**, **Hierarchy** follows records and variants, groups siblings with shared name prefixes, and opens lists of records as tables. **Bags** highlights inputs upstream of a selected node. **JSON** edits the same payload directly. The first successful run is the baseline. Choose **Compare to baseline** from **More tools** to save or select a named snapshot. Later edits rerun the same scope and highlight changed values. **Input schema and outputs** shows the compiler's types and encodings. Imported scopes that call an external module need that module's compiled artifacts in the corpus's `_build` directory. Restart the explorer to refresh source and compiler metadata after editing corpus source files.

For a curated view, add a `catala-explorer.json` manifest at the corpus root. [The runnable permit example](examples/permit) shows the whole setup:

```sh
./scripts/start.sh --corpus examples/permit
```

1. Provide `entry` for the rules file, `fixture` for a Catala scenario wrapper, and `scope` for the wrapper scope to execute. Declare the scenario’s inputs and outputs in the wrapper. The explorer reads both from Catala and submits scenario values as JSON.
2. Use optional `fields` metadata to set a label, control type, and default for a declared input. Use `min` and `max` for integer and date controls and label/value objects in `options` for a choice control. Other declared inputs get JSON controls. Existing `.in` templates still use their manifest fields and `@field_id@` substitutions.
3. Place visible `nodes` on a grid with `column` and `row`, and connect them left to right with `edges`. An editable node shares its ID with its `field`. Other nodes use a `trace` array of event names, such as `["review", "PermitReview", "eligible"]`. Include the local call alias to distinguish repeated scope calls. An optional `value_path` drills into record fields, and an `inputs` object names additional trace paths to show.
4. Boolean gates map to **Open** and **Closed**. For enum results, add a `states` map from trace values to statuses, such as `{"Qualified": "open", "NotApplicable": "not_applicable"}`. Set `when` on an edge to a gate ID to show when that link is active. Set `outcome` to the node used for the headline comparison.
5. The inspector uses source coordinates from the trace. Add `source` with a corpus-relative `file` and a one-based `line` (optionally `end`) to highlight a specific rule.

Use trusted local corpora. Imported scenarios with external modules use the corpus’s compiled `_build` artifacts. Optional scenario examples can use authored labels and connections. Catala supplies the dependency graphs, inferred workflow levels, and live scope signatures. Trace order records a concrete run.

In **Hierarchy** and **Bags**, a record input starts collapsed with its type and field count. Expand it to browse the schema, search for a field, or open **Edit fields**. Clicking a record node in **Run** opens its input outline. If a field belongs to an optional record that is absent, its search result takes you to the variant selector.

In the **JSON** input layout, empty fields preview a template generated from their Catala schema. Choose **Insert template** to edit it and replace each `…` with a JSON value. You can also remove fields you intend to omit where the schema allows it.

## Review the visualization prototypes

- **Explain this output** traces upstream dependencies and opens the corresponding node evidence. **Rule exceptions** loads alternatives and their source positions from Catala. A candidate is marked as observed only when the trace supports it.
- **Replay comparison** compares the pinned and current outputs, aligns repeated calls, and shows candidate value handoffs. Use **Export comparison JSON** to save both runs and their provenance locally.
- **Replay experiments** runs bounded one- or two-input sweeps, searches for an outcome, and shows how a local case file splits across observed paths. Scrub a one-input sweep and inspect transitions between adjacent samples. Save results to **Compare saved cases** to compare independent candidates without editing the live draft.
- **Compiler experiments** maps compilation units and compares the same scope in two configured local sources. Point the launcher at two checkouts to compare their recorded Git revisions. **Local corpus index** builds a searchable, downloadable inventory of selected source files.

## Browse a corpus pack

Load a [corpus pack](docs/corpus-packs.md) to add workflow spaces and replay examples to a local corpus.

```sh
./scripts/start.sh --pack examples/permit/pack.json
```

Choose **Workflow** in the sidebar and select **Permit application** to follow two Catala stages. **Independent review** shares the first scope. The URL records the selected space when you open either stage. Pick **Adult applicant** from the search page to replay the same inputs.

Use `explorer.case_export` to capture replay facts from calls made in Catala test scopes. Repeat `--test` to choose particular tests.

```sh
uv run --locked python -m explorer.case_export --pack examples/permit/pack.json \
  --catalog permit --scope PermitReview tests/review.catala_en
```

## Replay diagnostics

Optional values may be left blank. A blank required list is sent as an empty list when its schema allows zero rows. Use **Run with current inputs** on a draft to ask Catala directly about incomplete inputs. Catala’s diagnostic appears beside the replay controls.

Start the local servers with `CATALA_EXPLORER_LOG_LEVEL=DEBUG ./scripts/start.sh` for JSON logs on stderr. Add `debug=1` to the explorer URL and enable Verbose in Chrome DevTools to see browser events. Match the `request_id` in the browser, Node, and Python logs. Logs include route, timing, validation stage, and compiler exit status. Replay input values and trace payloads stay out of the logs.

## Checks

Run the locked development tools with `uv`.

```sh
git clone https://github.com/CatalaLang/catala-examples.git ../catala-examples
uv sync --locked
npm ci
uv run --locked pre-commit install
./scripts/quality-gate.sh
```

The gate runs strict mypy and basedpyright on `explorer/` and `tests/`. It fails on basedpyright warnings and enforces 90% Python line coverage across the backend, including subprocesses. The tests use Catala, Clerk, the public examples checkout at the path above, and the bundled permit fixture.

Commit hooks check for secrets with `detect-secrets` and lint Python and Markdown. If `leaktk` is on PATH, pre-commit also runs LeakTK against staged changes. Install `markdownlint-cli2` on PATH. The pre-push hooks run the Python quality gate and the browser suite.

The browser gate uses Google Chrome from PATH when available. Set `PLAYWRIGHT_CHROME` to use another installed Chrome executable, or run `npx playwright install chromium` to install Playwright’s browser.

```sh
./scripts/browser-gate.sh
```

## License

Catala Explorer is licensed under the [Apache License 2.0](LICENSE).
