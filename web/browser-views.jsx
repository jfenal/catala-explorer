import {Fragment, useEffect, useMemo, useState} from "react";
import {dependencies} from "./api.js";
import {scopeFlow, walk} from "./graph.js";
import {Graph} from "./graph-view.jsx";
import {Button, Code, Disclosure, Select} from "./ui.jsx";

export function useRequest(key, load) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (key == null) return;
    let active = true;
    load().then(data => {
      if (active) setResult({key, data});
    }, error => {
      if (active) setResult({key, error});
    });
    return () => { active = false; };
  }, [key]); // The key describes every argument to the request.
  return key != null && result?.key === key ? result : {};
}

export function DependencyLists({graph, selected, onSelect}) {
  const edges = graph.edges.map(link => ({source: String(link.from), target: String(link.to)}));
  const groups = [["backward", "Upstream"], ["forward", "Downstream"]].map(([direction, title]) =>
    [title, [...walk(edges, selected, direction).visited].filter(([, depth]) => depth > 0)]);
  return <>
    <div className="pf-v6-l-grid pf-m-all-12-col pf-m-all-4-col-on-md pf-m-gutter pf-v6-u-my-md">
      {groups.map(([title, entries], index) => <Fragment key={title}>
        {index === 1 && <div className="pf-v6-c-card pf-m-compact"><div className="pf-v6-c-card__body">
          <small>Selected</small><br/><strong className="pf-v6-u-text-break-word">{graph.nodes[selected]}</strong>
        </div></div>}
        <section className="pf-v6-c-card pf-m-compact">
          <h3 className="pf-v6-c-card__title">{title}</h3>
          <div className="pf-v6-c-card__body pf-v6-l-stack">
            {entries.some(([, depth]) => depth === 1) ? entries.filter(([, depth]) => depth === 1).map(([id]) =>
              <Button key={id} variant="link" onClick={() => onSelect(id)}>{graph.nodes[id]}</Button>) : <p>None</p>}
          </div>
        </section>
      </Fragment>)}
    </div>
    <div className="pf-v6-l-grid pf-m-all-12-col pf-m-all-6-col-on-md pf-m-gutter">
      {groups.filter(([, entries]) => entries.some(([, depth]) => depth > 1)).map(([title, entries]) =>
        <section key={title}><h3>Farther {title.toLowerCase()}</h3>
          <ul className="pf-v6-c-list pf-m-plain">
            {entries.filter(([, depth]) => depth > 1).map(([id, depth]) => <li key={id}>
              <Button variant="link" onClick={() => onSelect(id)}>{graph.nodes[id]} · {depth} steps away</Button>
            </li>)}
          </ul>
        </section>)}
    </div>
  </>;
}

function DependencyDiagram({label, flow, inspectLink, current, baseline, summary}) {
  const [selected, setSelected] = useState(null);
  const [direction, setDirection] = useState("both");
  const displayed = useMemo(() => ({
    nodes: Object.fromEntries(flow.nodes.map(node => [node.id, node.title])),
    edges: flow.edges.map(link => ({from: link.source, to: link.target})),
  }), [flow]);
  return <div className="pf-v6-l-stack pf-m-gutter">
    <Graph graph={flow} label={label} selected={selected} direction={direction} onSelect={setSelected} onDirectionChange={setDirection}
      current={current} baseline={baseline} summary={summary} roomy/>
    {selected !== null && <section>
      <h3 className="pf-v6-c-title pf-m-lg pf-v6-u-text-break-word">{displayed.nodes[selected]}</h3>
      <DependencyLists graph={displayed} selected={selected} onSelect={setSelected}/>
      {inspectLink?.(selected, displayed.nodes[selected])}
    </section>}
  </div>;
}

function OpenScope({scope, scopes, file, onGraph}) {
  return scopes.includes(scope) && <Button onClick={() => onGraph(file, scope)}>Open scope graph</Button>;
}

function CallItem({call, index}) {
  const title = call.binding && call.binding !== call.scope ? `${call.binding} · ${call.scope}` : call.scope;
  const [number, children] = index;
  return <li data-call={call.binding ?? call.scope}>
    <Disclosure title={`${number}. ${title}`}>
      {call.source && <p className="pf-v6-u-text-break-word">{call.source.file}:{call.source.line}</p>}
      <div className="pf-v6-l-grid pf-m-all-12-col pf-m-all-6-col-on-md pf-m-gutter">
        {[[ "Observed inputs", call.inputs], ["Outputs", call.outputs]].map(([label, payload]) =>
          <section key={label}><h3>{label}</h3><Code>{JSON.stringify(payload, null, 2)}</Code></section>)}
      </div>
    </Disclosure>
    {call.children.length > 0 && <ol className="pf-v6-c-list pf-m-plain pf-v6-u-pl-lg">
      {call.children.map((child, position) => <CallItem key={position} call={child} index={children[position]}/>)}
    </ol>}
  </li>;
}

function indexCalls(call, start) {
  let next = start + 1;
  const children = call.children.map(child => {
    const [branch, after] = indexCalls(child, next);
    next = after;
    return branch;
  });
  return [[start, children], next];
}

export function EndToEnd({id, file, graph, onGraph}) {
  const {data, error} = useRequest(file ?? "", () => dependencies(id, file, true));
  const local = useMemo(() => Object.keys(graph.intra_scopes), [graph]);
  const inter = data?.inter_scopes ?? graph.inter_scopes;
  const flow = useMemo(() => scopeFlow(inter, local, local), [inter, local]);
  return <div className="pf-v6-l-stack pf-m-gutter">
    <section>
      <h2 className="pf-v6-c-title pf-m-xl">Possible dependencies</h2>
      <p className="pf-v6-u-my-sm">{error
        ? "Showing the available file-level dependencies. Catala could not load cross-file dependencies."
        : data ? "Arrows point from a dependency to the scope or definition that uses it."
          : "Reading cross-file dependencies…"}</p>
      {(data || error) && flow.nodes.length > 0 && <DependencyDiagram label="End-to-end dependency graph"
        flow={flow} inspectLink={(_, scope) => <OpenScope {...{scope, scopes: local, file, onGraph}}/>}/>}
    </section>
  </div>;
}

export function ConfiguredWorkflows({workflows, space, metadata, onGraph}) {
  const {data, error} = workflows;
  const [selection, setSelection] = useState(space ?? metadata.configuredWorkflow);
  const paths = data?.paths;
  if (!data) return error ? <p role="alert">{error.message}</p> : <p role="status">Reading configured workflows…</p>;
  if (!paths.length) return <p>No workflows configured.</p>;
  const chosen = paths.find(path => path.id === selection) ?? paths[0];
  return <section className="pf-v6-l-stack pf-m-gutter">
    <h2 className="pf-v6-c-title pf-m-xl">Configured workflows</h2>
    <Select id="compiler-configured-path" label="Configured path" value={chosen.id}
      options={paths.map(path => [path.id, path.label ?? path.id])} onChange={next => {
        metadata.configuredWorkflow = next;
        setSelection(next);
      }}/>
    <ol className="pf-v6-c-list" aria-label="Configured stages">{chosen.stages.map(stage => {
      const facts = Array.isArray(stage.fact_paths) ? stage.fact_paths : [];
      return <li key={stage.id} className="pf-v6-u-text-break-word">
        <code>{stage.id}</code>{" "}
        {stage.file && stage.scope ? <Button variant="link" onClick={() => onGraph(stage.file, stage.scope, chosen.id)}>
          {stage.scope}
        </Button> : stage.scope}
        {(facts.length > 0 || stage.kind) && <p>{facts.length ? facts.join(", ") : stage.kind}</p>}
      </li>;
    })}</ol>
  </section>;
}

export function ObservedCalls({calls}) {
  if (!calls) return <p>Run the scope to see the calls Catala records.</p>;
  return <section aria-label="Observed execution">
    <h2 className="pf-v6-c-title pf-m-xl">Observed execution</h2>
    <ol className="pf-v6-c-list pf-m-plain"><CallItem call={calls} index={indexCalls(calls, 1)[0]}/></ol>
  </section>;
}
