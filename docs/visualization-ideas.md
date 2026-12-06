# Catala Explorer visualization ideas

## Prototypes to review

| In the browser | Try it |
| --- | --- |
| **Explain this output** | Select an output, open its explanation, and follow an upstream value to its source or select the **Possible upstream input** to focus its field. Open **Rule exceptions** to inspect compiler alternatives. |
| **Scope inputs** | Switch between hierarchy, bags, and JSON. Search for a field or follow a missing-input link. In a list of records, compare a filtered or sorted view with the submitted order and use **Preview Catala inputs** to inspect the payload. |
| **Replay comparison** | Pin a result, edit a fact, and search the changed output fields. Align repeated calls, inspect candidate handoffs, or download the comparison with its trace and provenance. |
| **Replay experiments** | Sweep one or two inputs, search for a different or exact outcome, or load a JSON case file to see observed paths. Save two successful cases to compare them against each other while keeping the live draft. |
| **Compiler experiments** | Open the dependency map for the selected source or compare the same scope in two configured local checkouts. Replay the same facts in each and inspect the first difference. |
| **Local corpus index** | Index matching source files in batches, search the discovered scopes, open a scope graph, or download the index. |

Handoffs are marked as candidates when the trace shows equal values and the compiler exposes no binding dependency. Line-item results appear when the recorded outputs can be matched unambiguously to the submitted rows. Experiments check up to 36 cases and retain failures in the chart. The corpus index processes up to 20 files per batch. Saved cases live in the current browser session and retain a shared starting payload, changed input paths, and the recorded traces.

## What the browser can show today

Catala supplies the scopes, input and output schemas, and dependency graphs. The browser uses those graphs to assemble workflow levels across scopes and within a selected scope. A run adds concrete values and scope calls, including repeated invocations. Corpus metadata can supply a configured business sequence as another view.

Two experiments show where to go further. Catala’s exception command returned the base rule, overriding rule, guard position, and legal headings for the US example’s `gain_cap`. A scope with a large required input record can expose dozens of top-level properties. The browser expands that record into typed fields. Finding the fields relevant to a particular decision is the next problem.

## Most useful next views

| View | What a programmer could see | What a rule consumer could see |
| --- | --- | --- |
| **Explain this output** | Follow a value upstream to the expression, its observed inputs, and the rule or exception with its source span. Inspect unobserved alternative rules in the exception tree. | Start from the result and read the facts used, the intermediate decisions, and the source clauses that support the explanation. Expand details one step at a time. |
| **Schema-driven inputs** | Edit nested records, arrays, and enum payloads with types and required fields visible. Switch to JSON when needed. | Open a long input record in sections. Search for a fact, see whether it is required, and distinguish an omitted value from an explicit zero or false. |
| **Compare two runs** | Inspect a diff keyed by scope invocation and binding, so two calls to the same scope stay distinct. See the first changed inputs and the downstream differences they produced. | Pin a result, change a fact, and see which decisions and outcomes changed. Carry the inputs, source references, corpus revision, and compiler version into a local export. |

The first slice I’d build is **Explain this output** for any simulated scope. Start with one output, walk its observed upstream values, and link each piece of evidence to Catala source. Bring in the static exception tree on demand. A rule can be identified as the one that fired when a trace supplies matching evidence. The browser can show a candidate and its source when the trace supplies less detail.

## Build the input form while walking backward

Start at any output or gate and follow the dependency graph backward. When the walk reaches a declared input, open its schema in place. Resolve referenced types as each record, list, or variant is expanded, then render the appropriate control at each editable leaf. The complete input tree stays available alongside the walk, so a user can reach any required input before the first replay.

```mermaid
flowchart LR
    A[Selected output or gate] --> B[Upstream computations and calls]
    B --> C[Editable scope inputs]
    C --> D[Nested records, lists, and variants]
    D --> E[Typed leaf controls]
    E --> F[Replay with edited inputs]
```

- **Generate the controls from Catala’s schema.** Records become expandable groups, arrays get an editor for their item type, and enum variants get a choice followed by the selected variant’s payload. Use exact, compiler-compatible encodings for dates, money, and large numbers. Keep a synchronized JSON view for advanced edits and unfamiliar schema shapes.
- **Keep the data binding across calls.** Show values computed by a caller as read-only and link them back to the input the user can edit. Give every control its full input path so identically named fields in different records stay distinct.
- **Use evidence to focus the form.** Before replay, highlight inputs reachable in the dependency graph. After replay, highlight the fields the trace can attribute to the selected output. If Catala exposes only a record-level dependency, highlight that record and keep its descendants available on expansion.
- **Preserve what the user entered.** Collapsing a branch keeps its values. Handle omissions, explicit null, false, zero, and empty lists according to the schema. Attach compiler validation errors to the field path when that information is available.

### Two layouts for the same inputs

- **Hierarchy** follows Catala’s record, list, and variant structure. It gives programmers a direct view of the payload and helps users locate a field by its full path.
- **Bags** collect the facts needed for a task or workflow stage into flat groups. Discover those groups from corpus metadata when available. Workflow stages can declare relevant fact paths. For a corpus with no bag metadata, the backward walk can produce a bag of the inputs reachable from the selected output or scope.

Both layouts edit the same values through the same full input paths. If a fact appears in multiple bags, edit it once and reflect the change everywhere. Switching layouts preserves edits and replay results. Keep optional bags absent until populated or explicitly enabled, subject to Catala’s schema. Mark each fact’s schema requirement and its relevance to the selected path separately.

### Line-item tables for bills of materials and quotes

When Catala declares a list of records, offer an editable table inside the hierarchy or a bag. Each record becomes a row and its scalar fields become columns with schema-generated controls. Expand a row to edit nested records, lists, and variant payloads.

Let users add, duplicate, and remove rows. Keep sorting and filtering local to the view and provide a separate way to change the order sent to Catala. Put validation messages on the affected cell or row. When a replay exposes line-level results such as prices, eligibility, or totals, display them alongside the inputs and link them to the trace when the evidence identifies the line. The table and JSON view edit the same list.

Try this on a large record. Select an output, follow its upstream link to the record, expand a nested property, and edit it in place. Verify that the typed form and JSON view produce the same Catala inputs and that the browser can show what changed after replay. Then repeat on an imported corpus with different record and variant names and no scenario manifest.

### Automatic grouping tested against US and French tax scopes

1. **Start with the compiler schema.** Resolve references and preserve record boundaries. Use a variant selector to expose its payload. Use tables for lists of records and keep the original input paths.
2. **Group repeated names within a record.** Tokenize sibling field names and create expandable groups only for prefixes shared by multiple siblings. Keep the original field names visible and leave unmatched fields in the record. A prefix is a navigation label. The schema still determines the field type and whether an input is required.
3. **Overlay bags from evidence.** Use exact fact paths from workflow metadata when present and graph reachability for the selected output or step. A dependency on the whole record points to that record. Attribute a specific leaf to a decision when the compiler or trace identifies it.

| Scope tested | Groups produced from its schema |
| --- | --- |
| US `Section121TwoPasses` | `ReturnType` exposes the single, joint, and surviving-spouse branches. The joint branch contains two separate `PersonalData` records. In each, the two `property_…` fields form a group with two date-range tables whose columns are `begin` and `end`. The previous-sale variant exposes its date only when that branch has a payload. |
| French `TraitementsSalairesFoyerFiscal` | Top-level records separate each declarant from household income. The second declarant is a variant and dependents are a list that reuses the 26-field declaration schema. Within each declaration, the tested prefix rule finds groups such as `pensions` with six fields and `gains` with three. Household income has eight `rentes` fields. The schema also supplies an item type for exceptional or deferred income, which can use a table. |

The tested prefix rule also produced broad labels such as `autre` in French. Let users search all fields and expand the original record. Any friendlier display labels should come from source or corpus metadata. A change to a declaration should flow through automatically without editing the browser. The French declaration schema requires all 26 properties, so collapsing a group leaves its validation requirements intact.

## Design review with Five Whys and Five What-Ifs

### Five Whys

**Observed problem.** A user exploring an output has to figure out which part of a large input structure to edit. A large required record can have dozens of top-level properties.

1. **Why is the first edit hard to find?** A scope form can expose an entire record even when the user is investigating one output.
2. **Why does the form expose the whole record?** It is generated from the scope’s input schema, which describes every input the scope can accept.
3. **Why does the schema leave relevance open?** It describes the input structure and validation, while Catala’s dependency graph describes how computations depend on those inputs.
4. **Why is selecting an upstream node insufficient?** The dependency can reach a whole record or a value supplied by an earlier call. The editable fact may be deeper in the record or farther upstream.
5. **Why keep the full form accessible after focusing the walk?** Replay still validates the whole input, and the graph or trace may expose a dependency only at record level.

**Design decision.** Use one editable payload with a complete schema view and an output-focused bag. Explain the scope of the available evidence at the point where the walk stops. Treat this causal chain as a working hypothesis and check it with representative tasks. [Five Whys method](https://en.wikipedia.org/wiki/Five_whys)

### Five What-Ifs

| What if… | Design response | Check |
| --- | --- | --- |
| Two paths need the same fact? | Bind controls by their full input path and retain one value. | Edit in Bags, switch to Hierarchy and JSON, and replay the same payload. |
| An optional fact is absent, zero, false, or explicitly null? | Preserve distinct schema-supported states. Let the user opt into nested payloads. | Exercise an optional record and verify the submitted shape in JSON and the trace. |
| A user edits a line and then inserts or removes another row? | Keep each edit attached to its row and preserve submitted order. | Edit a US ownership period, add and remove another row, then check the first row and replay result. |
| The walk encounters a computed upstream value? | Link to its producer and continue toward editable facts. | Follow the fee handoff between the two permit review invocations. |
| The compiler exposes a record-level dependency and the record is large? | Focus the record, expose its groups on demand, and keep every required field reachable. | Expand a French declarant record and check that all fields remain accessible and required fields still gate replay. |

For the next iteration, time three tasks in the schema view and the output-focused view. Find an editable fact from a result, change a line item, and resume a partially completed form. Track wrong-field edits and successful replays alongside time. Add a what-if case when a user finds a failure, and keep it as a regression check once the failure can be reproduced.

### Five What-Ifs for inventing features

Start each question with a capability we would like the browser to have. Sketch the experience, identify the available evidence, and pick a small experiment. If an experiment reveals another opportunity, use it for the next question.

| What if we wanted to… | Small experiment |
| --- | --- |
| **Build the next question from the result someone wants?** | Pick an output and let the browser offer one editable fact from its upstream bag. Show the dependency that led to the question, and let the user open the whole form at any time. |
| **See the different outcomes just beyond the current case?** | Sample one editable numeric or date field around its current value. Show actual Catala results on a strip and open the trace at any point. |
| **Ask which fact change might produce a chosen result?** | Lock the other inputs and try a short list of user-supplied values. Return the first matching replay with the input edit and trace attached. |
| **Move backward through a run and change a fact at the point it mattered?** | Open a fee handoff in the two-stage permit trace, follow it to an editable input, and replay into a second timeline beside the original. |
| **See which decisions a change to the corpus can affect?** | Compare the compiler’s upstream and downstream paths for a selected scope across two local revisions. Replay one saved case against both and show where their traces diverge. |

## More experimental visualizations

### A map of outcomes across inputs

Choose two numeric or date fields and give each a range. Render a grid whose cells show the output from an actual Catala run. Draw the boundary where eligibility flips, a benefit changes, or an approval route moves. Click a cell to open its full trace. For a single input, show a strip of outcomes with labeled transition points. Keep sampled points visible and show evaluation failures as their own state.

This would make threshold effects and interactions legible to both audiences. Programmers could turn interesting points into regression cases. Consumers could compare nearby situations with their other facts held fixed. The range, sampling resolution, and fixed facts should travel with the chart.

### A search for a different outcome

Pick an outcome to explore and lock any facts that should stay fixed. Search a bounded, user-selected set of values for a case with a different result. Show the facts changed, the number of cases tried, the scopes that changed, and the exact replay used to verify the result.

This could answer “Which of these editable facts could change the decision?” It would also find useful edge cases for programmers. Start with enums, booleans, and user-supplied values for numeric fields. A displayed candidate needs a successful replay, and the explored range sets the bounds of the search.

### A timeline of value handoffs

Arrange one lane per scope invocation and advance a replay cursor through the observed calls. A connector shows an output being consumed as another call’s input. Clicking one reveals the two values and their source positions. A parallel baseline lane highlights the first handoff that differs.

This would show why the two calls in the permit pipeline are meaningful. Both invoke the same scope, and the final invocation consumes the fee produced by the initial one. The timeline would use trace order. A toggle could reveal compiler dependencies for steps that were possible in other runs.

### A corpus-scale dependency map

Start with clusters of modules or shared source directories. Zoom into scopes, and then into variables. Search for a rule or click one module to show its direct callers and transitive dependents. Scale a cluster by scope count, and expose exact counts and lists on selection. A matrix view could make dense dependency changes between two corpus revisions easier to compare.

This would help programmers estimate the impact of a rule change and give consumers a way to see which parts of a corpus contribute to their selected outcome. Build the map from compiler output. Compile on demand for routine browsing and offer a local precomputed index for a large corpus.

### An alluvial view of a set of runs

Load a local file of example cases and show how cases split across observed gates and converge into outcomes. Band widths encode case counts, and each band links to the replays it represents. A programmer could drill into the smallest branch to inspect surprising cases. A consumer could see why similar examples take different routes.

Counts describe the supplied cases. Sampled or synthetic cases should be identifiable, and the view should keep the underlying inputs inspectable locally.

## How to evaluate the first slice

- **US tax** — inspect an output influenced by the joint-return cap and open the base and overriding rules with their source headings.
- **French income tax** — lower the pensions and follow the changed values through the deduction and proration steps.
- **Permit workflows** — open both stages from the application space and inspect their compiler-discovered inputs. Use a scope with a large record to test deep forms.
- **A bare imported corpus** — derive the permit call sequence, retain both invocations, and show the fee handoff. Rename an input and output in Catala and confirm that the browser follows the change without a scenario manifest.

Use the compiler, the selected corpus, and recorded replay data as the sources for every view. Indexes and chart data may be precomputed locally from those sources. Include source revision and compiler version in anything that can be reopened or exported.

## Five what-ifs for getting a complex replay to run

| What if… | Design response | How to test it |
| --- | --- | --- |
| A form looks complete, but replay is waiting? | Put replay readiness beside the controls. Link each reported input path to its editor and open its enclosing groups. | Leave a French salary input blank inside a long record and get to its control from the diagnostic. |
| A blank can mean omission, no rows, or an unfinished scalar? | Show the payload state derived from the schema at the field. Offer a preview of the values Catala will receive. | Compare an omitted context input, a present empty period list, and a required date left blank. |
| A rule only covers a certain year or a narrow branch? | Link a compiler failure to the rule and any guard locations the compiler identifies. Show a supported range only when the source provides enough evidence. | Start the French salary declaration with 2025, follow the pension diagnostic, then replay with 2023. |
| A record is too large to inspect as one output? | Show the current output first. Let users filter a structural diff by changed field and expand a list into a table when it contains records. | Check the French household run and a nested result from another corpus for the first changed field. |
| A user could compare two candidate paths without duplicating a complex form? | Keep one shared draft and store only the changed input paths per candidate. Place the two observed call trees side by side and align calls by binding. | Compare two French declarations and two permit workflows while preserving independent pinned references. |

A bigger experiment is to walk backward from a desired outcome and suggest the inputs to investigate first. Rank inputs using observed traces and static dependencies. Show the matching source guards and preserve the distinction between a reachable candidate and a replay that actually produced the outcome.
