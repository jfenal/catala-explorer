import {useEffect, useId, useMemo, useState} from "react";
import {api, exceptionsRoute, scopeRoute} from "./api.js";
import {scopeFlow, walk} from "./graph.js";
import {Graph} from "./graph-view.jsx";
import {Button, Code, Disclosure, Select} from "./ui.jsx";

function route(kind, id, fields) {
  return `/api/${kind}/${id}?${new URLSearchParams(fields)}`;
}

function useData(url) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    api(url, {signal: controller.signal}).then(
      data => { if (!controller.signal.aborted) setResult({url, data}); },
      error => { if (!controller.signal.aborted) setResult({url, error}); },
    );
    return () => controller.abort();
  }, [url]);
  return url && result?.url === url ? result : {};
}

function Source({source}) {
  if (!source) return null;
  const lines = source.text.split("\n");
  return <div className="pf-v6-u-my-sm">
    {source.heading && <p>{source.heading}</p>}
    <p className="pf-v6-u-text-break-word"><code>{source.file}:{source.line}</code></p>
    <Code>{lines.map((text, index) => {
      const line = source.first + index;
      const numbered = `${line}  ${text}\n`;
      return line >= source.line && line <= (source.end_line ?? source.line)
        ? <mark key={line}>{numbered}</mark> : numbered;
    })}</Code>
  </div>;
}

function ruleSourceMatches(rule, observedSource) {
  const source = rule.source;
  return observedSource && source && source.file === observedSource.file
    && source.line <= observedSource.line && observedSource.line <= source.end_line;
}

function RuleBranches({trees, observedSource}) {
  return <ul className="pf-v6-c-list">
    {trees.map((tree, index) => <li key={index}>
      <strong className="pf-v6-u-text-break-word">{tree.label.replaceAll("_", " ")}</strong>
      {tree.rules.map((rule, position) => <div key={position} className="pf-v6-u-my-sm">
        {ruleSourceMatches(rule, observedSource) && <p><strong>Trace references this source line</strong></p>}
        {rule.condition_text && <p>Condition <code>{rule.condition_text}</code></p>}
        <Source source={rule.source}/>
        {rule.condition_source && <Disclosure title="Condition source"><Source source={rule.condition_source}/></Disclosure>}
      </div>)}
      {tree.exceptions.length > 0 && <RuleBranches trees={tree.exceptions} observedSource={observedSource}/>}
    </li>)}
  </ul>;
}

export function StaticExceptions({id, file, scope, variable, observedSource}) {
  const [open, setOpen] = useState(false);
  const url = id && file && scope && variable && !scope.startsWith("@")
    ? exceptionsRoute(id, file, scope, variable) : null;
  const {data, error} = useData(open ? url : null);
  if (!url) return null;
  return <Disclosure title="Rule exceptions" onToggle={event => setOpen(event.currentTarget.open)}>
    <p>Catala’s candidate definitions and override conditions for <code>{variable}</code>.</p>
    {error ? <div role="alert">
      <p>Catala could not provide an exception tree for this variable.</p>
      <Disclosure title="Catala diagnostic"><Code>{error.message}</Code></Disclosure>
    </div> : data ? data.trees.length
      ? <RuleBranches trees={data.trees} observedSource={observedSource}/>
      : <p>{data.reason ?? "Catala returned no definitions for this variable."}</p>
      : <p role="status">Reading candidate rules…</p>}
  </Disclosure>;
}

function MapLinks({map, selected, onSelect}) {
  const lists = [["backward", "Dependencies"], ["forward", "Dependents"]].map(([direction, label]) => {
    const reachable = [...walk(map.dependencies, selected, direction).visited].filter(([, depth]) => depth);
    return [label, reachable];
  });
  return <div className="pf-v6-l-grid pf-m-all-12-col pf-m-all-6-col-on-md pf-m-gutter">
    {lists.map(([label, entries]) => <section key={label}>
      <h3 className="pf-v6-c-title pf-m-md">{label} ({entries.length})</h3>
      {entries.length ? <ul className="pf-v6-c-list pf-m-plain">
        {entries.map(([name, depth]) => <li key={name}>
          <Button variant="link" onClick={() => onSelect(name)}>{name}</Button>
          <small>{depth === 1 ? "Direct" : `${depth} steps`}</small>
        </li>)}
      </ul> : <p>None</p>}
    </section>)}
  </div>;
}

function CorpusMapDiagram({map, onGraph}) {
  const uid = useId();
  const [selection, select] = useState(null);
  const local = map.units.find(unit => unit.file === map.compiled_file);
  const names = useMemo(() => map.units.flatMap(unit => [...unit.scopes, ...unit.definitions]), [map]);
  const selected = names.includes(selection) ? selection : local?.scopes[0] ?? names[0];
  const diagram = useMemo(() => selected ? scopeFlow({
    nodes: Object.fromEntries(names.map(name => [name, name])),
    edges: map.dependencies.map(edge => ({from: edge.source, to: edge.target})),
  }, [selected], local?.scopes ?? [], true) : null, [map, names, selected, local]);
  const max = Math.max(1, ...map.units.map(unit => unit.scopes.length + unit.definitions.length));
  return <div className="pf-v6-l-stack pf-m-gutter">
    <p>Compiled source <code>{map.compiled_file}</code>. Arrows point from dependencies to their consumers.</p>
    <Disclosure title="Source directories">
      {map.source_groups.map(({directory, files}) => <Disclosure key={directory} title={`${directory} (${files.length} files)`}>
        <ul className="pf-v6-c-list pf-m-plain">
          {files.map(file => <li key={file}><Button variant="link" onClick={() => onGraph(file)}>{file}</Button></li>)}
        </ul>
      </Disclosure>)}
    </Disclosure>
    <Disclosure title="Compilation units">
      {map.units.map(unit => {
        const size = unit.scopes.length + unit.definitions.length;
        return <Disclosure key={unit.name} title={`${unit.name} (${size} definitions)`}>
          <meter min={0} max={max} value={size} aria-label={`Definition count for ${unit.name}`}>{size}</meter>
          <ul className="pf-v6-c-list pf-m-plain">
            {[...unit.scopes, ...unit.definitions].map(name => <li key={name}>
              <Button variant="link" onClick={() => select(name)}>{name}</Button>
            </li>)}
          </ul>
        </Disclosure>;
      })}
    </Disclosure>
    {diagram && <section className="pf-v6-l-stack pf-m-gutter">
      <Select id={uid} label="Map focus" options={names.map(name => [name, name])}
        value={selected} onChange={select}/>
      <Graph graph={diagram} label="Corpus dependency map" selected={selected}
        direction="both" onSelect={select} roomy/>
      {local?.scopes.includes(selected) && <div>
        <Button onClick={() => onGraph(map.compiled_file, selected)}>Inspect scope variables</Button>
      </div>}
      <MapLinks map={map} selected={selected} onSelect={select}/>
    </section>}
  </div>;
}

function CorpusMap({id, file, onGraph}) {
  const [open, setOpen] = useState(false);
  const {data, error} = useData(open ? route("dependency-map", id, {file}) : null);
  return <Disclosure title="Corpus dependency map" onToggle={event => setOpen(event.currentTarget.open)}>
    {error ? <p role="alert">{error.message}</p> : data ? <CorpusMapDiagram map={data} onGraph={onGraph}/>
      : <p role="status">Reading compiler dependencies…</p>}
  </Disclosure>;
}

function Changes({title, delta}) {
  const rows = [
    ["Added definitions", delta.added_nodes], ["Removed definitions", delta.removed_nodes],
    ["Added dependencies", delta.added_dependencies.map(edge => `${edge.source} → ${edge.target}`)],
    ["Removed dependencies", delta.removed_dependencies.map(edge => `${edge.source} → ${edge.target}`)],
  ].filter(([, items]) => items.length);
  return <section className="pf-v6-u-my-sm">
    <h3 className="pf-v6-c-title pf-m-md">{title}</h3>
    {rows.length ? rows.map(([label, items]) => <Disclosure key={label} title={`${label} (${items.length})`} open>
      <ul className="pf-v6-c-list">{items.map(item => <li key={item}><code>{item}</code></li>)}</ul>
    </Disclosure>) : <p>No dependency changes.</p>}
  </section>;
}

function Snapshot({label, snapshot}) {
  return <p className="pf-v6-u-text-break-word">
    <strong>{label}</strong> {snapshot.file} · Catala {snapshot.compiler_version ?? "version unavailable"}
    {snapshot.revision && <> · <code>{snapshot.revision}</code></>}
    {snapshot.working_tree_dirty && <> · local changes</>}
  </p>;
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  }
  return value;
}

function firstDifference(before, after, path = []) {
  const label = call => call && [call.binding, call.scope].filter(Boolean).join(" · ");
  const left = label(before);
  const right = label(after);
  const current = [...path, left ?? right];
  const key = current.join(" › ");
  if (left !== right) return {key, property: "Call", before: left, after: right};
  if (!before) return null;
  if (JSON.stringify(stable(before.inputs)) !== JSON.stringify(stable(after.inputs))) {
    return {key, property: "Inputs", before: before.inputs, after: after.inputs};
  }
  for (let index = 0; index < Math.max(before.children.length, after.children.length); index++) {
    const next = firstDifference(before.children[index], after.children[index], [...current, `Call ${index + 1}`]);
    if (next) return next;
  }
  if (JSON.stringify(stable(before.outputs)) !== JSON.stringify(stable(after.outputs))) {
    return {key, property: "Outputs", before: before.outputs, after: after.outputs};
  }
  return null;
}

function ReplayedVersions({inputs, comparison, selected}) {
  const [request, setRequest] = useState(null);
  const [observed, setObserved] = useState(null);
  const submitted = observed?.request === request ? observed.result : null;
  const running = request !== null && submitted === null;
  if (!inputs) return <p>Run a case to replay those inputs against both sources.</p>;
  const replay = async () => {
    const pending = Symbol();
    setRequest(pending);
    const options = {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(inputs)};
    const result = await Promise.allSettled([comparison.before, comparison.after].map(snapshot =>
      api(scopeRoute(snapshot.corpus, snapshot.file, selected), options)));
    setObserved({request: pending, result});
  };
  const equivalent = submitted?.every(item => item.status === "fulfilled");
  const difference = equivalent ? firstDifference(submitted[0].value.calls, submitted[1].value.calls) : null;
  return <div className="pf-v6-l-stack pf-m-gutter">
    <div><Button onClick={replay} disabled={running}>{running ? "Replaying both sources…" : "Replay latest case on both sources"}</Button></div>
    {submitted?.map((item, index) => {
      const label = index ? "After" : "Before";
      return item.status === "rejected" ? <p role="alert" key={label}>{label}: {item.reason.message}</p> :
        <Disclosure title={`${label} outputs`} key={label}><Code>{JSON.stringify(item.value.calls?.outputs, null, 2)}</Code></Disclosure>;
    })}
    {equivalent && (difference ? <Disclosure title={`First observed difference: ${difference.property}`} open>
      <p>{difference.key}</p>
      <Code>{JSON.stringify({before: difference.before, after: difference.after}, null, 2)}</Code>
    </Disclosure> : <p>Same observed call sequence, inputs, and outputs.</p>)}
  </div>;
}

function RevisionComparison({id, file, scopes, scope, corpora, active}) {
  const uid = useId();
  const available = Object.entries(corpora ?? {}).filter(([, corpus]) => corpus.files?.length);
  const [other, setOther] = useState(null);
  const [otherFile, setOtherFile] = useState(null);
  const [scopeChoice, setScope] = useState(null);
  const [submission, setSubmission] = useState(null);
  const chosen = available.find(([key]) => key === other) ?? available.find(([key]) => key !== id) ?? available[0];
  const [after, corpus] = chosen ?? [];
  const target = corpus?.files.includes(otherFile) ? otherFile : corpus?.files.find(path => path === file) ?? corpus?.entry;
  const selected = scopes.includes(scopeChoice) ? scopeChoice : scopes.includes(scope) ? scope : scopes[0];
  const url = after && target && selected ? route("compare", id, {file, other: after, other_file: target, scope: selected}) : null;
  const {data, error} = useData(submission === url ? submission : null);
  const replayInputs = active?.auto?.discovery.scope === selected && (active.auto.file === file || active.compiledFile === file)
    ? active.current?.facts : null;
  if (!available.length || !scopes.length) return null;
  return <Disclosure title="Compare local sources">
    <div className="pf-v6-l-stack pf-m-gutter">
      <p>Compare the selected scope with another configured local source. The working files may include uncommitted changes.</p>
      <div className="pf-v6-l-grid pf-m-all-12-col pf-m-all-4-col-on-md pf-m-gutter">
        <Select id={`${uid}-scope`} label="Comparison scope" options={scopes.map(name => [name, name])}
          value={selected} onChange={setScope}/>
        <Select id={`${uid}-corpus`} label="Comparison corpus" options={available.map(([key, item]) => [key, item.title])}
          value={after} onChange={key => {setOther(key); setOtherFile(null);}}/>
        <Select id={`${uid}-file`} label="Comparison source" options={(corpus?.files ?? []).map(path => [path, path])}
          value={target} onChange={setOtherFile}/>
      </div>
      <div><Button onClick={() => setSubmission(url)} disabled={!url || submission === url && !data && !error}>Compare dependencies</Button></div>
      {submission === url && (error ? <p role="alert">{error.message}</p> : data ? <div>
        <Snapshot label="Before" snapshot={data.before}/>
        <Snapshot label="After" snapshot={data.after}/>
        <Changes title="Scope variables" delta={data.variables}/>
        <Changes title="Upstream and downstream scope dependencies" delta={data.scopes}/>
        <ReplayedVersions key={url} inputs={replayInputs} comparison={data} selected={selected}/>
      </div> : submission && <p role="status">Comparing compiler graphs…</p>)}
    </div>
  </Disclosure>;
}

export function CompilerExperiments({id, file, scope, corpora, graph, active, onGraph, onScope}) {
  const uid = useId();
  const scopes = Object.keys(graph?.intra_scopes ?? {});
  const {data: signature, error} = useData(scope ? scopeRoute(id, file, scope) : null);
  const variables = signature?.rule_variables ?? [];
  const [variable, setVariable] = useState(null);
  const currentNode = active?.demo.nodes.find(node => node.id === active.selected);
  const observed = active?.auto?.discovery.scope === scope && (active.auto.file === file || active.compiledFile === file);
  const chosen = variables.includes(variable) ? variable : observed && variables.includes(currentNode?.title)
    ? currentNode.title : variables[0];
  if (!file || !graph) return null;
  return <section className="pf-v6-l-stack pf-m-gutter pf-v6-u-my-lg" aria-label="Compiler experiments">
    {scopes.length > 0 && <Select id={`${uid}-scope`} label="Scope for rule exceptions" value={scope}
      options={scopes.map(name => [name, name])} onChange={onScope}/>}
    {scope && !signature && !error && <p role="status">Reading rule variables…</p>}
    {error && <p role="alert">Catala could not read the scope signature. {error.message}</p>}
    {signature && !variables.length && <p>This scope has no variables with Catala rules to explain.</p>}
    {variables.length > 0 && <div>
      <Select id={uid} label="Explain variable" value={chosen}
        options={[...new Set(variables)].map(name => [name, name])} onChange={setVariable}/>
      <StaticExceptions {...{id, file, scope}} variable={chosen}
        observedSource={observed && currentNode?.title === chosen ? active.current?.nodes[currentNode.id]?.source : null}/>
    </div>}
    <CorpusMap {...{id, file, onGraph}}/>
    <RevisionComparison {...{id, file, scope, corpora, active, scopes}}/>
  </section>;
}
