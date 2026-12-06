import {useEffect, useId, useMemo, useRef, useState} from "react";
import {api} from "./api.js";
import {format} from "./evidence.js";
import {statuses} from "./graph.js";
import {caseInputChanges} from "./replay-comparison.mjs";
import {Button, Code, Disclosure, Select} from "./ui.jsx";
import {
  changedScopes, discoverExperimentFields, encodeCandidate, evaluateCases, isRangeField, maxCases, maxSamples,
  observedOutcome, outcomeSignature, parseCandidates, parseCaseFile, rangeValues, replaceFact, sameValue,
} from "./experiment-data.mjs";

const deadlineMs = 90000;
const maxFileBytes = 512 * 1024;
const modes = [["range", "Range sweep"], ["search", "Outcome search"], ["paths", "Case paths"]];
const tableClass = "pf-v6-c-table pf-m-compact pf-m-grid-md";
const stackClass = "pf-v6-l-stack pf-m-gutter";

function LabeledControl({label, multiline, ...props}) {
  const id = useId();
  return <div className="pf-v6-l-stack">
    <label htmlFor={id}>{label}</label>
    <span className="pf-v6-c-form-control">
      {multiline ? <textarea id={id} rows={3} {...props}/> : <input id={id} {...props}/>}
    </span>
  </div>;
}

function rangeDefaults(field) {
  const value = field.raw ?? (typeof field.value === "number" || typeof field.value === "string" ? String(field.value) : "");
  return {from: value, to: value, samples: "5"};
}

function RangeBounds({field, range, disabled, update}) {
  const type = field.kind === "date" ? "date" : "text";
  return <div className="pf-v6-l-flex pf-m-gap-sm">
    <LabeledControl label={`${field.label} from`} type={type} value={range.from} disabled={disabled}
      onChange={event => update({...range, from: event.target.value})}/>
    <LabeledControl label={`${field.label} to`} type={type} value={range.to} disabled={disabled}
      onChange={event => update({...range, to: event.target.value})}/>
    <LabeledControl label={`${field.label} samples`} type="number" min="2" max={maxSamples} value={range.samples}
      disabled={disabled} onChange={event => update({...range, samples: event.target.value})}/>
  </div>;
}

function outputLabel(run, outcome) {
  const evidence = run?.nodes?.[outcome.id];
  return observedOutcome(evidence) ? evidence.value === null ? "null" : format(evidence.value, outcome.currency, outcome.locale)
    : statuses[evidence?.status] ?? "No trace value";
}

function resultKey(item, outcome) {
  return item.error ? "failed" : outcomeSignature(item.run?.nodes?.[outcome.id]);
}

function SweepResults({batch, onSelect, onTransition}) {
  const {items, outcome, axes: [x, y]} = batch;
  const sampled = new Map(items.map(item => [item.index, item]));
  const rows = y?.points ?? [null];
  const [sample, setSample] = useState(0);
  const here = sampled.get(sample);
  const previous = sampled.get(sample - 1);
  const transition = here?.run && previous?.run && resultKey(here, outcome) !== resultKey(previous, outcome);
  return <div className={stackClass}>
    <p>{x.field.label} sampled at {x.points.length} values{y && ` × ${y.field.label} at ${y.points.length} values`}. {outcome.title} is shown for each replay.</p>
    {!y && items.length > 1 && <div className="pf-v6-l-stack">
      <LabeledControl label={`Scrub ${x.field.label} samples`} type="range" min="0" max={items.length - 1} step="1"
        value={sample} onChange={event => {
          const index = Number(event.target.value);
          setSample(index);
          onSelect(sampled.get(index));
        }}/>
      <p>{String(x.points[sample])} · {here?.run ? outputLabel(here.run, outcome) : "No recorded result"}</p>
      {transition && onTransition && <div><Button onClick={() => onTransition(outcome.id, previous.run, here.run)}>
        Inspect change between {String(x.points[sample - 1])} and {String(x.points[sample])}
      </Button></div>}
    </div>}
    <div className="pf-v6-c-scroll-outer-wrapper"><div className="pf-v6-c-scroll-inner-wrapper">
      <table className={tableClass} aria-label={`${outcome.title} range sweep`}>
        <thead><tr>{y && <th scope="col">{y.field.label} / {x.field.label}</th>}
          {x.points.map(point => <th scope="col" key={point}>{String(point)}</th>)}</tr></thead>
        <tbody>{rows.map((row, rowIndex) => <tr key={row ?? "strip"} className="pf-v6-c-table__tr">
          {y && <th scope="row">{String(row)}</th>}
          {x.points.map((point, columnIndex) => {
            const index = rowIndex * x.points.length + columnIndex;
            const item = sampled.get(index);
            const left = columnIndex > 0 && sampled.get(index - 1);
            const above = rowIndex > 0 && sampled.get(index - x.points.length);
            const differs = other => item && other && !item.error && !other.error
              && resultKey(item, outcome) !== resultKey(other, outcome);
            const fromLeft = differs(left);
            const fromAbove = differs(above);
            const boundary = [fromLeft && "left", fromAbove && "above"].filter(Boolean).join(" and ");
            return <td key={point} data-label={String(point)} className={fromLeft ? "pf-m-border-left" : undefined}>
              {fromAbove && <hr className="pf-v6-c-divider" aria-hidden="true"/>}
              {item ? <div className="pf-v6-l-stack">
              <Button variant={item.error ? "danger" : "link"} onClick={() => onSelect(item)}
                aria-label={`${item.label}: ${item.error ? "Evaluation failed" : outputLabel(item.run, outcome)}`}>
                {item.error ? "Evaluation failed" : outputLabel(item.run, outcome)}
              </Button>
              {boundary && <small className="pf-v6-u-font-weight-bold">Transition from {boundary}</small>}
            </div> : "Not evaluated"}</td>;
          })}
        </tr>)}</tbody>
      </table>
    </div></div>
  </div>;
}

function SearchResults({batch, onSelect}) {
  const {items, base, outcome, target} = batch;
  const match = items.find(item => matchesOutcome(item.run, base, outcome, target));
  const scopes = match ? changedScopes(base.calls, match.run.calls) : [];
  return <div className={stackClass}>
    <p>{match ? `Found a matching replay for ${outcome.title}.` : `No matching replay among the evaluated candidates for ${outcome.title}.`}</p>
    {match && <div>
      <p>{match.label} changed from {displayValue(match.before)} to {displayValue(match.after)}.</p>
      <p>Scopes with changed outputs or invocation presence{scopes.length ? ` · ${scopes.join(", ")}` : " · None recorded"}</p>
    </div>}
    <table className={tableClass} aria-label="Evaluated candidates">
      <thead><tr><th scope="col">Input</th><th scope="col">Candidate</th><th scope="col">{outcome.title}</th></tr></thead>
      <tbody>{items.map(item => <tr key={item.index}>
        <th scope="row">{item.label}</th>
        <td data-label="Candidate">{displayValue(item.after)}</td>
        <td data-label={outcome.title}><Button variant={item.error ? "danger" : "link"} onClick={() => onSelect(item)}>
          {item.error ? "Evaluation failed" : outputLabel(item.run, outcome)}
        </Button></td>
      </tr>)}</tbody>
    </table>
  </div>;
}

function matchesOutcome(run, base, outcome, target) {
  const evidence = run?.nodes?.[outcome.id];
  return observedOutcome(evidence) && (target !== undefined ? sameValue(evidence.value, target)
    : outcomeSignature(evidence) !== outcomeSignature(base.nodes?.[outcome.id]));
}

const failedCategory = {key: "failed", label: "Evaluation failed"};

function observedCalls(call) {
  return call ? [[call.binding, call.scope].filter(Boolean).join(" · "), ...(call.children ?? []).map(observedCalls)] : [];
}

function callLabel([label, ...children]) {
  if (!label) return "No scope calls recorded";
  return children.length ? `${label} (${children.map(callLabel).join(", ")})` : label;
}

function caseStages(items, demo, outcome) {
  const gates = demo.nodes.filter(node => node.kind === "gate" || node.kind === "scope" && items.some(item =>
    typeof item.run?.nodes?.[node.id]?.value === "boolean"));
  const stages = [
    ...gates.slice(0, 4).map(gate => ({label: gate.title, read: run => ({
      key: outcomeSignature(run.nodes?.[gate.id]), label: outputLabel(run, gate),
    })})),
    {label: "Observed scope route", read: run => {
      const calls = observedCalls(run.calls);
      return {key: JSON.stringify(calls), label: callLabel(calls)};
    }},
    {label: outcome.title, read: run => ({key: outcomeSignature(run.nodes?.[outcome.id]), label: outputLabel(run, outcome)})},
  ];
  return {stages, hiddenGates: Math.max(0, gates.length - 4)};
}

function layoutCases(items, stages) {
  const columns = stages.map(() => new Map());
  const links = stages.slice(1).map(() => new Map());
  for (const item of items) {
    const path = stages.map(stage => item.run ? stage.read(item.run) : failedCategory);
    for (const [index, category] of path.entries()) {
      const group = columns[index].get(category.key) ?? {...category, count: 0, incoming: 0, outgoing: 0};
      group.count += 1;
      columns[index].set(category.key, group);
      if (index === 0) continue;
      const source = path[index - 1];
      const linkKey = JSON.stringify([source.key, category.key]);
      const link = links[index - 1].get(linkKey) ?? {key: linkKey, source, target: category, items: []};
      link.items.push(item);
      links[index - 1].set(linkKey, link);
    }
  }
  const unit = 8;
  let height = 60;
  for (const column of columns) {
    let y = 33;
    for (const group of column.values()) {
      group.y = y;
      y += group.count * unit + 18;
    }
    height = Math.max(height, y - 10);
  }
  const bands = links.flatMap((linksAtStage, index) => [...linksAtStage.values()].map(link => {
    const from = columns[index].get(link.source.key);
    const to = columns[index + 1].get(link.target.key);
    const x = 25 + index * 190 + 8;
    const nextX = x + 182;
    const start = from.y + from.outgoing;
    const end = to.y + to.incoming;
    const width = link.items.length * unit;
    from.outgoing += width;
    to.incoming += width;
    const c1 = x + 90;
    const c2 = nextX - 90;
    return {...link, index, shape: `M${x} ${start} C${c1} ${start},${c2} ${end},${nextX} ${end}
      v${width} C${c2} ${end + width},${c1} ${start + width},${x} ${start + width} Z`};
  }));
  return {columns, bands, height, unit};
}

function shortLabel(text, max = 24) {
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

function CasePaths({batch, demo, onSelect}) {
  const [picked, setPicked] = useState(null);
  const {items, outcome, filename} = batch;
  const {stages, hiddenGates} = caseStages(items, demo, outcome);
  const {columns, bands, height, unit} = layoutCases(items, stages);
  const activeBand = bands.find(band => band.index === picked?.index && band.key === picked?.key);
  const bandLabel = band => `${band.source.label} → ${band.target.label} · ${band.items.length} ${band.items.length === 1 ? "case" : "cases"}`;
  const choose = band => setPicked(activeBand === band ? null : {key: band.key, index: band.index});
  return <div className={stackClass}>
    <p>Band widths count only the supplied cases in {filename}. {hiddenGates > 0 && `Showing the first ${stages.length - 2} gates of ${hiddenGates + stages.length - 2} available.`}</p>
    {items.length > 0 && <div className="pf-v6-c-scroll-outer-wrapper"><div className="pf-v6-c-scroll-inner-wrapper">
      <svg aria-label="Case flow by observed gate, scope route and outcome" width="100%" viewBox={`0 0 ${stages.length * 190} ${height}`}>
        {bands.map(band => <path key={`${band.index}-${band.key}`} d={band.shape}
          fill={band.source === failedCategory ? "var(--pf-t--global--color--status--danger--default)" : "var(--pf-t--global--color--brand--default)"}
          fillOpacity={activeBand === band ? 0.9 : 0.35} role="button" tabIndex="0" cursor="pointer"
          aria-label={bandLabel(band)} aria-pressed={activeBand === band} onClick={() => choose(band)}
          onKeyDown={event => {
            if (!["Enter", " "].includes(event.key)) return;
            event.preventDefault();
            choose(band);
          }}><title>{bandLabel(band)}</title></path>)}
        {columns.map((column, index) => <g key={stages[index].label + index} transform={`translate(${25 + index * 190}, 0)`}>
          <text y="17" fill="currentColor" fontSize="12" fontWeight="600"><title>{stages[index].label}</title>{shortLabel(stages[index].label)}</text>
          {[...column.values()].map(group => <g key={group.key}>
            <title>{group.label} · {group.count}</title>
            <rect width="8" height={group.count * unit} y={group.y} fill="currentColor"/>
            <text pointerEvents="none" x="13" y={group.y - 2} fill="currentColor" fontSize="11">
              {shortLabel(group.label, 22)} · {group.count}
            </text>
          </g>)}
        </g>)}
      </svg>
    </div></div>}
    {activeBand && <div className="pf-v6-l-flex pf-m-gap-sm">
      <span>{bandLabel(activeBand)}</span><Button onClick={() => setPicked(null)}>Show all cases</Button>
    </div>}
    <table className={tableClass} aria-label="Case path replays">
      <thead><tr><th scope="col">Case</th><th scope="col">Observed scope route</th><th scope="col">{outcome.title}</th></tr></thead>
      <tbody>{(activeBand?.items ?? items).map(item => <tr key={item.index}>
        <th scope="row"><Button variant="link" onClick={() => onSelect(item)}>{item.label}</Button>
          {item.source && <div>{item.source}</div>}</th>
        <td data-label="Observed scope route">{item.run ? callLabel(observedCalls(item.run.calls)) : "—"}</td>
        <td data-label={outcome.title}>{item.run ? outputLabel(item.run, outcome) : "Evaluation failed"}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

function displayValue(value) {
  return value === undefined ? "Omitted" : JSON.stringify(value);
}

function SelectedCase({item, outcome, reference, onInspect}) {
  const save = () => {
    const {facts, ...run} = item.run;
    onInspect({run, label: item.label, reference, changes: caseInputChanges(reference, facts ?? item.facts)});
  };
  return <section className={stackClass} aria-label="Selected experiment replay">
    <h3 className="pf-v6-c-title pf-m-md">{item.label}</h3>
    {item.error && <div role="alert"><p>Catala could not evaluate this case.</p>
      <Disclosure title="Catala diagnostic"><Code>{item.error}</Code></Disclosure></div>}
    {item.run && <p>{outcome.title} · {outputLabel(item.run, outcome)}</p>}
    {item.run && onInspect && <div><Button onClick={save}>
      Save case for comparison
    </Button></div>}
    <Disclosure title="Submitted facts"><Code>{JSON.stringify(item.facts, null, 2)}</Code></Disclosure>
    {item.run && <>
      <Disclosure title="Scope call trace"><Code>{JSON.stringify(item.run.calls, null, 2)}</Code></Disclosure>
      <Disclosure title="Replay node evidence"><Code>{JSON.stringify(item.run.nodes, null, 2)}</Code></Disclosure>
    </>}
  </section>;
}

export function ReplayExperiments({active, onInput, onInspect, onTransition, open}) {
  const {demo, route} = active;
  const base = active.current ?? active.baseline;
  const fields = useMemo(() => discoverExperimentFields(demo, base?.facts ?? {}), [demo, base]);
  const rangeFields = fields.filter(isRangeField);
  const outputs = demo.nodes.filter(node => node.kind === "output" || node.id === demo.outcome)
    .map(node => ({...node, locale: demo.locale}));
  const [mode, setMode] = useState("range");
  const [outcomeKey, setOutcomeKey] = useState(demo.outcome);
  const [primaryKey, setPrimaryKey] = useState("");
  const [secondaryKey, setSecondaryKey] = useState("");
  const [searchKey, setSearchKey] = useState("");
  const [ranges, setRanges] = useState({});
  const [targetMode, setTargetMode] = useState("different");
  const [targetValue, setTargetValue] = useState("");
  const [candidateRaw, setCandidateRaw] = useState({});
  const [choiceFlags, setChoiceFlags] = useState({});
  const [caseFile, setCaseFile] = useState(null);
  const [job, setJob] = useState(null);
  const [batch, setBatch] = useState(null);
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState(null);
  const controller = useRef(null);
  const uid = useId();
  const outcome = outputs.find(node => node.id === outcomeKey) ?? outputs[0];
  const primary = rangeFields.find(field => field.key === primaryKey) ?? rangeFields[0];
  const secondary = rangeFields.find(field => field.key === secondaryKey && field.key !== primary?.key);
  const search = fields.find(field => field.key === searchKey) ?? fields[0];
  const searchChoices = search?.choices?.filter(value => !sameValue(value, search.value));
  const disabled = Boolean(job);
  const visible = batch?.mode === mode && batch;
  useEffect(() => () => {
    const inflight = controller.current;
    controller.current = null;
    inflight?.abort();
  }, []);

  const options = items => items.map(field => [field.key, field.label]);
  const changeRange = (field, range) => setRanges(old => ({...old, [field.key]: range}));
  const baseRange = field => ranges[field.key] ?? rangeDefaults(field);
  const run = async () => {
    if (controller.current || !outcome) return;
    setError(null);
    setSelected(null);
    setBatch(null);
    const cancel = new AbortController();
    controller.current = cancel;
    setJob({count: 0});
    const timer = setTimeout(() => cancel.abort("time limit"), deadlineMs);
    try {
      let cases;
      let axes;
      let target;
      if (mode === "paths") {
        if (caseFile.size > maxFileBytes) throw new Error("Choose a JSON file no larger than 512 KiB.");
        cases = parseCaseFile(await caseFile.text(), new Set(demo.fields.map(field => field.id)));
      } else if (mode === "range") {
        axes = [primary, secondary].filter(Boolean).map(field => {
          const {from, to, samples} = baseRange(field);
          return {field, points: rangeValues(field, from, to, Number(samples))};
        });
        cases = (axes[1]?.points ?? [undefined]).flatMap(y => axes[0].points.map(x => {
          let facts = replaceFact(base.facts, primary.path, encodeCandidate(primary, x));
          if (secondary) facts = replaceFact(facts, secondary.path, encodeCandidate(secondary, y));
          return {facts, label: `${primary.label} = ${String(x)}${secondary ? ` · ${secondary.label} = ${String(y)}` : ""}`};
        }));
      } else {
        if (targetMode === "value") target = JSON.parse(targetValue);
        if (targetMode === "different" && !observedOutcome(base.nodes?.[outcome.id])) {
          throw new Error("Choose an outcome observed in the starting replay or search for an exact value.");
        }
        const values = searchChoices ? searchChoices.filter(value => choiceFlags[search.key]?.[JSON.stringify(value)] !== false)
          : parseCandidates(candidateRaw[search.key] ?? "", search);
        if (!values.length || values.length > maxCases) throw new Error(`Choose 1 to ${maxCases} values different from the starting fact.`);
        cases = values.map(value => ({facts: replaceFact(base.facts, search.path, value), label: search.label, before: search.value, after: value}));
      }
      if (controller.current !== cancel) return;
      setJob({count: 0, total: cases.length});
      const items = await evaluateCases(cases.map((item, index) => ({...item, index})), item => api(route, {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(item.facts), signal: cancel.signal,
      }), {
        signal: cancel.signal,
        onProgress: count => controller.current === cancel && setJob({count, total: cases.length}),
        firstMatch: mode === "search" ? result => matchesOutcome(result, base, outcome, target) : undefined,
      });
      if (controller.current === cancel) setBatch({id: crypto.randomUUID(), mode, base, outcome, axes, target, items, total: cases.length,
        stopped: cancel.signal.reason, filename: caseFile?.name});
    } catch (issue) {
      if (controller.current === cancel) setError(issue.message);
    } finally {
      clearTimeout(timer);
      if (controller.current === cancel) {
        controller.current = null;
        setJob(null);
      }
    }
  };

  return <Disclosure title="Replay experiments" id="replay-experiments" open={open}>
    <div className={stackClass}>
      <div className="pf-v6-l-flex pf-m-gap-sm">
        <Select id={`${uid}-mode`} label="Experiment" options={modes} value={mode} onChange={setMode} disabled={disabled}/>
        {outcome && <Select id={`${uid}-outcome`} label="Outcome" options={outputs.map(node => [node.id, node.title])}
          value={outcome.id} onChange={setOutcomeKey} disabled={disabled}/>}
      </div>
      {mode === "paths" ? <>
        <LabeledControl label="Local case file" type="file" accept="application/json,.json" disabled={disabled}
          onChange={event => setCaseFile(event.target.files?.[0] ?? null)}/>
        <p>Use a JSON array of input objects. For labeled cases, wrap inputs in an object with <code>facts</code>, <code>label</code>, and an optional <code>source</code> such as “sampled” or “synthetic”.</p>
      </> : !base ? <p>Run a starting replay to explore edits to its inputs.</p>
        : mode === "range" ? primary ? <>
          <div className="pf-v6-l-flex pf-m-gap-sm">
            <Select id={`${uid}-range`} label="First sweep field" options={options(rangeFields)} value={primary.key}
              onChange={setPrimaryKey} disabled={disabled}/>
            <Select id={`${uid}-range-2`} label="Second sweep field" options={[["", "One field only"],
              ...options(rangeFields.filter(field => field.key !== primary.key))]} value={secondary?.key ?? ""}
              onChange={setSecondaryKey} disabled={disabled}/>
          </div>
          <RangeBounds field={primary} range={baseRange(primary)} disabled={disabled} update={range => changeRange(primary, range)}/>
          {secondary && <RangeBounds field={secondary} range={baseRange(secondary)} disabled={disabled}
            update={range => changeRange(secondary, range)}/>}
          {onInput && <div><Button variant="link" onClick={() => onInput(primary.path.join("."))}>Locate {primary.label} in facts</Button></div>}
        </> : <p>The starting replay has no numeric or calendar date input to sample.</p>
        : search ? <>
          <div className="pf-v6-l-flex pf-m-gap-sm">
            <Select id={`${uid}-search`} label="Candidate field" options={options(fields)} value={search.key}
              onChange={setSearchKey} disabled={disabled}/>
            <Select id={`${uid}-target`} label="Find" options={[["different", "A different outcome"], ["value", "An exact outcome value"]]}
              value={targetMode} onChange={setTargetMode} disabled={disabled}/>
          </div>
          <p>All other facts stay at their starting values.</p>
          {targetMode === "value" && <LabeledControl label="Target JSON value" value={targetValue} disabled={disabled}
            onChange={event => setTargetValue(event.target.value)}/>}
          {searchChoices ? <fieldset className="pf-v6-l-stack" disabled={disabled}>
            <legend>Candidate values</legend>
            {searchChoices.map(value => {
              const key = JSON.stringify(value);
              return <label className="pf-v6-c-check" key={key}>
                <input className="pf-v6-c-check__input" type="checkbox" checked={choiceFlags[search.key]?.[key] !== false}
                  onChange={event => {
                    const checked = event.target.checked;
                    setChoiceFlags(old => ({...old, [search.key]: {...old[search.key], [key]: checked}}));
                  }}/>
                <span className="pf-v6-c-check__label">{displayValue(value)}</span>
              </label>;
            })}
            {!searchChoices.length && <p>No alternative values are declared for this input.</p>}
          </fieldset> : <LabeledControl label="Candidate values, one per line" multiline value={candidateRaw[search.key] ?? ""} disabled={disabled}
            onChange={event => setCandidateRaw(old => ({...old, [search.key]: event.target.value}))}/>}
          {onInput && <div><Button variant="link" onClick={() => onInput(search.path.join("."))}>Locate {search.label} in facts</Button></div>}
        </> : <p>The starting replay has no supported candidate field.</p>}
      <div className="pf-v6-l-flex pf-m-gap-sm">
        <Button variant="primary" disabled={disabled || !outcome || (mode === "paths" ? !caseFile : !base || !(mode === "range" ? primary : search))}
          onClick={run}>Run {modes.find(([key]) => key === mode)[1].toLowerCase()}</Button>
        {job && <Button onClick={() => controller.current?.abort("cancelled")}>Cancel experiment</Button>}
      </div>
      {error && <p role="alert">{error}</p>}
      <div role="status">{job ? job.total ? `Tried ${job.count} of ${job.total} cases…` : "Preparing cases…"
        : visible ? `Tried ${visible.items.length} of ${visible.total} cases${visible.stopped ? ` · stopped (${visible.stopped})` : ""}.` : ""}</div>
      {visible && <>
        {mode !== "paths" && <Disclosure title="Starting facts"><Code>{JSON.stringify(visible.base.facts, null, 2)}</Code></Disclosure>}
        {mode === "range" && <SweepResults key={visible.id} batch={visible} onSelect={setSelected} onTransition={onTransition}/>}
        {mode === "search" && <SearchResults batch={visible} onSelect={setSelected}/>}
        {mode === "paths" && <CasePaths batch={visible} demo={demo} onSelect={setSelected}/>}
        {selected && <SelectedCase key={selected.index} item={selected} outcome={visible.outcome}
          reference={visible.base?.facts ?? {}} onInspect={onInspect}/>}
      </>}
    </div>
  </Disclosure>;
}
