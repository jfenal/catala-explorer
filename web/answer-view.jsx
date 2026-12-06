import {useEffect, useMemo, useState} from "react";
import {changed, walk} from "./graph.js";
import {Button, Code, Disclosure} from "./ui.jsx";
import {store, stored} from "./workspace-state.mjs";

export function outputNodes(demo) {
  return demo.nodes.filter(node => node.kind === "output" || node.id === demo.outcome);
}

export function neededInputs(demo, outputs, missing) {
  const relevant = new Set(outputs.flatMap(node => [...walk(demo.edges, node.id, "backward").nodes]));
  const fields = demo.nodes.filter(node => node.field && relevant.has(node.id)).map(node => node.field);
  return new Set([...fields, ...missing.map(path => path.split(".", 1)[0])]);
}

function explainGraph(demo, output, current, baseline) {
  const nodes = new Map(demo.nodes.map(node => [node.id, node]));
  const parents = new Map(demo.nodes.map(node => [node.id, new Set()]));
  for (const edge of demo.edges) parents.get(edge.target)?.add(edge.source);
  const seen = new Set();
  function branch(id, depth) {
    const node = nodes.get(id);
    const now = current?.nodes[id];
    const before = baseline?.nodes[id];
    const repeated = seen.has(id) || depth >= 40;
    seen.add(id);
    const children = repeated ? [] : [...parents.get(id)].map(parent => branch(parent, depth + 1));
    const differs = changed(before, now);
    return {node, now, before, differs, repeated,
      source: now?.source ?? before?.source, children, affected: differs || children.some(child => child.affected)};
  }
  return branch(output.id, 0);
}

function EvidenceValue({node, evidence, summary}) {
  if (!evidence) return <span>No trace value</span>;
  if (evidence.value && typeof evidence.value === "object" && !node.summary)
    return <Disclosure title="View value"><Code>{JSON.stringify(evidence.value, null, 2)}</Code></Disclosure>;
  return <span>{summary(node, evidence)}</span>;
}

function Reason({item, summary, scopeKey}) {
  const {node, before, now, differs, repeated, source, children, affected} = item;
  const title = node.title + (differs ? " · Changed" : "");
  const preference = `reason:${scopeKey}:${node.id}`;
  const [override, setOverride] = useState(() => stored(preference, null));
  const open = override ?? affected;
  return <li className="pf-v6-u-text-break-word">
    {repeated ? <small>{node.title} · shared dependency</small> : <Disclosure title={title} open={open} onToggle={event => {
      const shown = event.currentTarget.open;
      if (shown !== open) {
        setOverride(shown);
        store(preference, shown);
      }
    }}>
      <div className="pf-v6-l-stack pf-m-gutter">
        {differs && <div>Before <EvidenceValue {...{node, evidence: before, summary}}/></div>}
        <div>{differs ? "Now " : ""}<EvidenceValue {...{node, evidence: now, summary}}/></div>
        {source?.text && <Disclosure title={`Source rule · ${source.file}:${source.line}`}>
          <Code>{source.text}</Code>
        </Disclosure>}
        {open && children.length > 0 && <ul className="pf-v6-c-list">{children.map(child =>
          <Reason key={child.node.id} item={child} {...{summary, scopeKey}}/>)}</ul>}
      </div>
    </Disclosure>}
  </li>;
}

export function Answers({active, outputs, summary, explain, opened}) {
  return <section aria-label="Live answer" className="pf-v6-c-page__main-section pf-m-sticky-top pf-v6-u-p-sm">
    <div className="pf-v6-l-stack pf-m-gutter">{outputs.map((node, index) => {
      const now = active.current?.nodes[node.id];
      const before = active.baseline?.nodes[node.id];
      const differs = changed(before, now);
      const Heading = index === 0 ? "h1" : "h2";
      return <div key={node.id} className="pf-v6-u-text-break-word">
        <Heading className="pf-v6-c-title pf-m-lg">{node.title}</Heading>
        {now ? <>
          {differs && <div>Before <EvidenceValue {...{node, evidence: before, summary}}/></div>}
          <div>{differs ? "Now " : ""}<EvidenceValue {...{node, evidence: now, summary}}/></div>
          <Button variant="link" aria-expanded={opened === node.id} onClick={() => explain(opened === node.id ? null : node.id)}>
            {opened === node.id ? "Hide explanation" : `Explain ${node.title}`}
          </Button>
        </> : <p>Awaiting run</p>}
      </div>;
    })}</div>
  </section>;
}

export function Explanation({active, output, summary, scopeKey}) {
  const root = useMemo(() => explainGraph(active.demo, output, active.current, active.baseline),
    [active.demo, active.current, active.baseline, output]);
  return <section aria-label="Answer explanation" className="pf-v6-l-stack pf-m-gutter">
    <h2 className="pf-v6-c-title pf-m-lg">Because</h2>
    <p>Possible dependencies with values Catala recorded for this run.</p>
    {root.children.length ? <ul className="pf-v6-c-list">{root.children.map(item =>
      <Reason key={item.node.id} item={item} {...{summary, scopeKey}}/>)}</ul>
      : <ul className="pf-v6-c-list"><Reason item={root} {...{summary, scopeKey}}/></ul>}
    {root.children.length > 0 && root.source?.text && <Disclosure title={`Answer rule · ${root.source.file}:${root.source.line}`}>
      <Code>{root.source.text}</Code>
    </Disclosure>}
  </section>;
}

export function useAnswerDetails(key) {
  const [opened, setOpened] = useState(() => stored("explanation:" + key, null));
  useEffect(() => store("explanation:" + key, opened), [key, opened]);
  return [opened, setOpened];
}
