import {useDeferredValue, useId, useMemo, useState} from "react";
import {Button, Code, Disclosure, Select} from "./ui.jsx";
import {
  alignCalls, comparisonExport, diffFields, displayPath, handoffsFor, runOutputs, upstreamInputs,
} from "./replay-comparison.mjs";

const views = [
  ["outputs", "Changed fields"],
  ["calls", "Call comparison"],
  ["handoffs", "Handoff timeline"],
];

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function valueText(value) {
  if (value === undefined) return "Omitted";
  return JSON.stringify(value);
}

function RecordList({records, title}) {
  const columns = [...new Set(records.flatMap(Object.keys))];
  if (!columns.length) return <Code>{JSON.stringify(records, null, 2)}</Code>;
  return <div className="pf-v6-c-scroll-inner-wrapper">
    <table className="pf-v6-c-table pf-m-compact" aria-label={title}>
      <thead><tr><th scope="col">Row</th>{columns.map(key => <th key={key} scope="col">{key}</th>)}</tr></thead>
      <tbody>{records.map((record, index) => <tr key={index}>
        <th scope="row">{index + 1}</th>
        {columns.map(key => <td key={key}><StructuredValue value={Object.hasOwn(record, key) ? record[key] : undefined}
          title={key}/></td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

function StructuredValue({value, title = "Value"}) {
  const [expanded, setExpanded] = useState(false);
  if (Array.isArray(value) && value.length && value.every(isRecord)) {
    return <Disclosure title={`${title} (${value.length} ${value.length === 1 ? "row" : "rows"})`}
      onToggle={event => {
        if (event.target === event.currentTarget) setExpanded(event.currentTarget.open);
      }}>
      {expanded && <RecordList records={value} title={title}/>}
    </Disclosure>;
  }
  if (isRecord(value) && Object.keys(value).length) {
    return <Disclosure title={title} onToggle={event => {
      if (event.target === event.currentTarget) setExpanded(event.currentTarget.open);
    }}>
      {expanded && <dl className="pf-v6-c-description-list pf-m-compact">
        {Object.entries(value).map(([key, item]) => <div key={key} className="pf-v6-c-description-list__group">
          <dt className="pf-v6-c-description-list__term"><span className="pf-v6-c-description-list__text">{key}</span></dt>
          <dd className="pf-v6-c-description-list__description"><div className="pf-v6-c-description-list__text">
            <StructuredValue value={item} title={key}/>
          </div></dd>
        </div>)}
      </dl>}
    </Disclosure>;
  }
  return <span className="pf-v6-u-text-break-word">{valueText(value)}</span>;
}

function nodeFor(demo, name) {
  return demo.nodes?.find(node => node.title === name)?.id;
}

function Outputs({before, current, demo, onInspect}) {
  const searchId = useId();
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim().toLowerCase());
  const changes = useMemo(() => before === undefined ? [] : diffFields(before, current), [before, current]);
  const matches = changes.filter(({path}) => displayPath(path).toLowerCase().includes(deferredSearch));
  return <section className="pf-v6-l-stack pf-m-gutter" aria-label="Output differences">
    <StructuredValue value={current} title="Current outputs"/>
    <div className="pf-v6-l-stack">
      <label htmlFor={searchId}>Search changed output fields</label>
      <span className="pf-v6-c-form-control">
        <input id={searchId} type="search" value={search} onChange={event => setSearch(event.target.value)}/>
      </span>
    </div>
    {!matches.length ? <p>{changes.length ? "No changed fields match the search."
      : before === undefined ? "Pin a baseline to compare output values." : "Output values match the baseline."}</p>
      : <div className="pf-v6-c-scroll-inner-wrapper">
        <table className="pf-v6-c-table pf-m-compact" aria-label="Changed output fields">
          <thead><tr><th scope="col">Field</th><th scope="col">Current</th><th scope="col">Baseline</th></tr></thead>
          <tbody>{matches.map(({path, current: value, baseline}) => {
            const node = nodeFor(demo, path[0]);
            const label = displayPath(path);
            return <tr key={JSON.stringify(path)}>
              <th scope="row" className="pf-v6-u-text-break-word">{node && onInspect
                ? <Button variant="link" onClick={() => onInspect(node)}>{label}</Button> : label}</th>
              <td><StructuredValue value={value} title={label}/></td>
              <td><StructuredValue value={baseline} title={label}/></td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
  </section>;
}

function nameFor(call) {
  return call.binding ? `${call.binding} · ${call.scope}` : call.scope;
}

function Source({source}) {
  return source?.file && <p className="pf-v6-u-text-break-word"><code>{source.file}:{source.line}</code></p>;
}

function CallValues({call}) {
  return call ? <div className="pf-v6-l-stack pf-m-gutter">
    <p>{call.scope}</p>
    <Source source={call.source}/>
    <Disclosure title="Inputs and outputs">
      <Code>{JSON.stringify({inputs: call.inputs, outputs: call.outputs}, null, 2)}</Code>
    </Disclosure>
  </div> : <p>Unobserved in this run</p>;
}

function callStatus({baseline, current}) {
  if (!baseline) return "Current only";
  if (!current) return "Baseline only";
  return baseline.scope !== current.scope ||
    diffFields(baseline.inputs, current.inputs).length || diffFields(baseline.outputs, current.outputs).length
    ? "Changed" : "Same values";
}

function Calls({rows, demo, onInspect}) {
  if (!rows.length) return <p>Scope calls are unavailable for this replay.</p>;
  const insets = ["", "pf-v6-u-pl-sm", "pf-v6-u-pl-md", "pf-v6-u-pl-lg"];
  return <div className="pf-v6-c-scroll-inner-wrapper">
    <table className="pf-v6-c-table pf-m-compact" aria-label="Aligned scope invocations">
      <thead><tr><th scope="col">Invocation</th><th scope="col">Baseline</th><th scope="col">Current</th></tr></thead>
      <tbody>{rows.map(row => {
        const call = row.current ?? row.baseline;
        const node = nodeFor(demo, call.binding);
        const title = nameFor(call);
        return <tr key={row.id}>
          <th scope="row">
            <div className={insets[Math.min(row.depth, insets.length - 1)]}>
              {node && onInspect ? <Button variant="link" onClick={() => onInspect(node)}>{title}</Button> : title}
              {row.occurrence > 1 && <div>Invocation {row.occurrence}</div>}
              <div>{callStatus(row)}</div>
            </div>
          </th>
          <td><CallValues call={row.baseline}/></td>
          <td><CallValues call={row.current}/></td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

function handoffLabel({from, to}) {
  return `${from.binding ?? from.scope}.${displayPath(from.path)} → ${to.binding ?? to.scope}.${displayPath(to.path)}`;
}

function HandoffSide({title, transfer}) {
  return <div className="pf-v6-l-grid__item pf-m-6-col-on-md">
    <section className="pf-v6-l-stack pf-m-gutter" aria-label={title}>
      <h3 className="pf-v6-c-title pf-m-md">{title}</h3>
      {!transfer ? <p>No matching handoff in this run</p> : <>
        <div>
          <p>Output from call {transfer.from.order}: {nameFor(transfer.from)} · {displayPath(transfer.from.path)}</p>
          <Source source={transfer.from.source}/>
          <StructuredValue value={transfer.from.value} title="Output value"/>
        </div>
        <div>
          <p>Input to call {transfer.to.order}: {nameFor(transfer.to)} · {displayPath(transfer.to.path)}</p>
          <Source source={transfer.to.source}/>
          <StructuredValue value={transfer.to.value} title="Input value"/>
        </div>
        <p>{transfer.compilerEdge ? "Equal values and a compiler dependency between the bindings."
          : "Equal values observed in order among calls to the same parent."}</p>
      </>}
    </section>
  </div>;
}

function changedHandoff(before, current) {
  return !before || !current || diffFields(before.from.value, current.from.value).length > 0;
}

function Handoffs({rows, demo, facts, onInput}) {
  const cursorId = useId();
  const [picked, setPicked] = useState(null);
  const old = useMemo(() => new Map(handoffsFor(rows, demo, "baseline").map(item => [item.id, item])), [rows, demo]);
  const next = useMemo(() => new Map(handoffsFor(rows, demo).map(item => [item.id, item])), [rows, demo]);
  const ids = [...new Set([...next.keys(), ...old.keys()])];
  if (!ids.length) return <p>No matching values were observed between distinct calls.</p>;
  const firstDifference = ids.find(id => changedHandoff(old.get(id), next.get(id)));
  const selected = ids.includes(picked) ? picked : firstDifference ?? ids[0];
  const index = ids.indexOf(selected);
  const before = old.get(selected);
  const current = next.get(selected);
  const upstream = current && upstreamInputs(current.from.callId, rows, [...next.values()], facts);
  return <section className="pf-v6-l-stack pf-m-gutter" aria-label="Observed handoff candidates">
    <p>Candidate handoffs pair earlier outputs with equal values in later calls. The compiler graph can support a match between bindings.</p>
    <Select id={cursorId} label="Handoff to inspect" value={selected} onChange={setPicked}
      options={ids.map((id, occurrence) => [id, `${occurrence + 1}. ${handoffLabel(next.get(id) ?? old.get(id))}`])}/>
    <div className="pf-v6-l-flex pf-m-gap-sm">
      <Button disabled={!index} onClick={() => setPicked(ids[index - 1])}>Previous handoff</Button>
      <Button disabled={index === ids.length - 1} onClick={() => setPicked(ids[index + 1])}>Next handoff</Button>
      {firstDifference && <Button variant="link" onClick={() => setPicked(firstDifference)}>First differing handoff</Button>}
    </div>
    <div className="pf-v6-l-grid pf-m-all-12-col pf-m-gutter">
      <HandoffSide title="Baseline handoff" transfer={before}/>
      <HandoffSide title="Current handoff" transfer={current}/>
    </div>
    {upstream?.length > 0 && onInput && <section className="pf-v6-l-stack pf-m-gutter">
      <h3 className="pf-v6-c-title pf-m-md">Editable input candidates</h3>
      <ul className="pf-v6-c-list">
        {upstream.map(path => <li key={JSON.stringify(path)}>
          <Button variant="link" onClick={() => onInput(path.join("."))}>Edit {displayPath(path)}</Button>
        </li>)}
      </ul>
    </section>}
  </section>;
}

function downloadComparison(active, provenance) {
  const payload = JSON.stringify(comparisonExport(active, provenance), null, 2) + "\n";
  const url = URL.createObjectURL(new Blob([payload], {type: "application/json"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = "catala-replay-comparison.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function ReplayComparison({active, onInput, onInspect, provenance}) {
  const titleId = useId();
  const [view, setView] = useState("outputs");
  const baseline = active?.baseline;
  const current = active?.current;
  const demo = active?.demo;
  const rows = useMemo(() => alignCalls(baseline?.calls, current?.calls), [baseline?.calls, current?.calls]);
  const output = useMemo(() => runOutputs(current, demo), [current, demo]);
  const baselineOutput = useMemo(() => runOutputs(baseline, demo), [baseline, demo]);
  if (!current) return null;
  return <section className="pf-v6-c-card" aria-labelledby={titleId}>
    <div className="pf-v6-c-card__title pf-v6-l-flex pf-m-justify-content-space-between">
      <h2 className="pf-v6-c-title pf-m-xl" id={titleId}>Replay comparison</h2>
      <Button onClick={() => downloadComparison(active, provenance)}>Export comparison JSON</Button>
    </div>
    <div className="pf-v6-c-card__body pf-v6-l-stack pf-m-gutter">
      <div className="pf-v6-c-toggle-group pf-m-compact" role="group" aria-label="Comparison view">
        {views.map(([key, label]) => <div key={key} className="pf-v6-c-toggle-group__item">
          <button type="button" className={`pf-v6-c-toggle-group__button${view === key ? " pf-m-selected" : ""}`}
            aria-pressed={view === key} onClick={() => setView(key)}>
            <span className="pf-v6-c-toggle-group__text">{label}</span>
          </button>
        </div>)}
      </div>
      {view === "outputs" ? <Outputs before={baselineOutput} current={output} {...{demo, onInspect}}/>
        : view === "calls" ? <Calls {...{rows, demo, onInspect}}/>
          : <Handoffs {...{rows, demo, onInput}} facts={current.facts}/>}
    </div>
  </section>;
}
