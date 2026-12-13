import {useCallback, useEffect, useRef, useState} from "react";
import {createRoot} from "react-dom/client";
import {api, dependencies, prepareReplay} from "./api.js";
import {Answers, Explanation, neededInputs, outputNodes, useAnswerDetails} from "./answer-view.jsx";
import {AppearanceControls} from "./appearance.jsx";
import {DependencyDiagram, EndToEnd, ObservedCalls, useRequest} from "./browser-views.jsx";
import {CompilerExperiments} from "./compiler-experiments.jsx";
import {CorpusIndex} from "./corpus-index.jsx";
import {scopeFlow} from "./graph.js";
import {summarize} from "./evidence.js";
import {Graph} from "./graph-view.jsx";
import {inputProperties, recordSummary} from "./input-editor.jsx";
import {CaseComparison} from "./case-comparison.jsx";
import {ReplayComparison} from "./replay-comparison.jsx";
import {ReplayExperiments} from "./replay-experiments.jsx";
import {Facts, Inspector, replayInputs, useReplay} from "./replay.jsx";
import {Button, Code, Disclosure, Select} from "./ui.jsx";
import {CorpusBrowse, CorpusHome, WorkspaceLink, useFind} from "./workspace-home.jsx";
import {changedPath, draftKey, outputPath, readRoute, stored, store, workspaceUrl} from "./workspace-state.mjs";

const desktop = matchMedia("(min-width: 75rem)");
const wideWorkspace = matchMedia("(min-width: 48rem)");

function useMedia(query) {
  const [matches, setMatches] = useState(query.matches);
  useEffect(() => {
    const change = () => setMatches(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, [query]);
  return matches;
}

function useLocation() {
  const [route, setRoute] = useState(() => readRoute(location.search));
  useEffect(() => {
    const pop = () => setRoute(readRoute(location.search));
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  const navigate = (next, replace = false) => {
    const url = workspaceUrl(next);
    if (location.pathname + location.search !== url) {
      window.history[replace ? "replaceState" : "pushState"](null, "", url);
      setRoute(readRoute(location.search));
    }
  };
  return [route, navigate];
}

function Masthead({id, corpora, onCorpus, onHome, sidebarOpen, sidebarToggle, toggleSidebar}) {
  return <header className="pf-v6-c-masthead pf-m-display-inline-on-md">
    <div className="pf-v6-c-masthead__main">
      <div className="pf-v6-c-masthead__toggle">
        <Button ref={sidebarToggle} variant="plain" aria-label="Toggle navigation" aria-controls="app-sidebar"
          aria-expanded={sidebarOpen} onClick={toggleSidebar}>☰</Button>
      </div>
      <div className="pf-v6-c-masthead__brand">
        <Button variant="link" onClick={onHome}>Catala Explorer</Button>
      </div>
    </div>
    <div className="pf-v6-c-masthead__content">
      <div className="pf-v6-c-toolbar pf-m-static pf-m-compact"><div className="pf-v6-c-toolbar__content">
        <div className="pf-v6-c-toolbar__content-section">
          <div className="pf-v6-c-toolbar__group pf-m-align-end">
            <div className="pf-v6-c-toolbar__item"><AppearanceControls/></div>
            <div className="pf-v6-c-toolbar__item">
              <Select id="corpus" label="Corpus" hideLabel value={id} disabled={!corpora} onChange={onCorpus}
                options={Object.entries(corpora ?? {}).map(([key, corpus]) => [key, corpus.title])}/>
            </div>
          </div>
        </div>
      </div></div>
    </div>
  </header>;
}

function ExplorerSidebar({id, catalog, route, resolved, index, open, onNavigate, onOpen, onFind, findLink, scopeKey}) {
  const file = route.file ?? catalog.entry;
  const scopes = index?.scopes ?? [];
  const filter = route.filter ?? "";
  const allFiles = index?.files ?? catalog.files ?? [];
  const files = allFiles.filter(path => path.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  const scopeOptions = scopes.filter(item => item.file === file);
  const openScope = (nextFile, scope) => onOpen({file: nextFile, scope, tab: route.tab});
  const current = scopeKey ? route.tab : route.analysis ? "analysis" : route.browseSpaces ? "workflow" : route.browse ? "files" : "home";
  const fileTarget = {corpus: id, browse: true};
  const links = [
    {key: "home", label: "Find a scope", target: {corpus: id, filter}},
    ...(scopeKey ? [["structure", "Structure"], ["run", "Run"]].map(([tab, label]) => ({
      key: tab, label, target: {...resolved, tab},
    })) : []),
    ...(catalog.configured_workflows ? [{
      key: "workflow", label: "Workflow",
      target: {...fileTarget, browseSpaces: true, space: route.space, stage: route.stage, filter},
    }] : []),
    {key: "files", label: "Corpus files", target: {...fileTarget, filter}},
    {key: "analysis", label: "Corpus tools", target: {corpus: id, analysis: true, file, filter}},
  ];
  return <aside id="app-sidebar" className={`pf-v6-c-page__sidebar ${open ? "pf-m-expanded" : "pf-m-collapsed"}`} inert={!open}>
    <div className="pf-v6-c-page__sidebar-main"><div className="pf-v6-c-page__sidebar-body">
      <nav className="pf-v6-c-nav" aria-label="Explorer views">
        <ul className="pf-v6-c-nav__list">
          {links.map(({key, label, target}) => <li key={key} className="pf-v6-c-nav__item">
            <WorkspaceLink to={target} onNavigate={key === "home" ? onFind : onNavigate}
              ref={key === "home" ? findLink : undefined} aria-keyshortcuts={key === "home" ? "Control+k Meta+k" : undefined}
              aria-current={current === key ? "page" : undefined}
              className={`pf-v6-c-nav__link${current === key ? " pf-m-current" : ""}`}>{label}</WorkspaceLink>
          </li>)}
        </ul>
      </nav>
      {scopeKey && allFiles.length > 0 && <div className="pf-v6-l-stack pf-m-gutter pf-v6-u-p-sm" aria-label="Scope selection">
        <span className="pf-v6-c-form-control">
          <input type="search" aria-label="Filter source files" placeholder="Filter source files" value={filter}
            onChange={event => onNavigate({...resolved, filter: event.target.value}, true)}/>
        </span>
        <Select id="sidebar-source" label="Source file" value={files.includes(file) ? file : ""}
          options={files.map(path => [path, path])} disabled={!files.length}
          emptyLabel={files.includes(file) ? undefined : files.length ? "Choose a source file" : "No matching source files"}
          onChange={next => {
            const scope = scopes.find(item => item.file === next)?.scope;
            if (scope) openScope(next, scope);
            else onNavigate({corpus: id, analysis: true, file: next, filter});
          }}/>
        {scopeOptions.length > 0 && <Select id="sidebar-scope" label="Scope" value={route.scope ?? ""}
          options={scopeOptions.map(item => [item.scope, item.scope])} onChange={scope => openScope(file, scope)}/>}
      </div>}
    </div></div>
  </aside>;
}

function ScopeSignature({demo}) {
  const levels = Object.entries(Object.groupBy(demo.nodes, node => node.column)).sort(([a], [b]) => Number(a) - Number(b));
  return <section aria-label="Inputs and outputs" className="pf-v6-l-stack pf-m-gutter">
    <dl className="pf-v6-c-description-list pf-m-horizontal">
      {[["Inputs", demo.fields.map(field => field.id)],
        ["Outputs", demo.outputs ?? outputNodes(demo).map(node => node.title)]].map(([label, names]) =>
        <div className="pf-v6-c-description-list__group" key={label}>
          <dt className="pf-v6-c-description-list__term">{label}</dt>
          <dd className="pf-v6-c-description-list__description">{names.join(", ") || "None"}</dd>
        </div>)}
    </dl>
    <Disclosure title="Dependency levels">
      <ol className="pf-v6-c-list" aria-label="Dependency levels">
        {levels.map(([level, nodes]) => <li key={level}>{nodes.map(node => node.title).join(", ")}</li>)}
      </ol>
    </Disclosure>
  </section>;
}

function CorpusAnalysis({id, catalog, route, corpora, navigate, onOpen}) {
  const file = route.file ?? catalog.entry ?? catalog.files?.[0];
  const mode = route.graph ?? "end";
  const {data: graph, error} = useRequest(file, () => dependencies(id, file));
  const onGraph = (nextFile, scope) => scope?.startsWith("@")
    ? navigate({...route, file: nextFile, graph: "end"})
    : onOpen({file: nextFile, scope, tab: "structure"});
  const compilerGraph = mode === "types" ? graph?.types : graph?.inter_scopes;
  const local = Object.keys(graph?.intra_scopes ?? {});
  return <section aria-label="Corpus tools" className="pf-v6-l-stack pf-m-gutter">
    <h1 className="pf-v6-c-title pf-m-2xl">Corpus tools</h1>
    <div className="pf-v6-l-flex pf-m-gap-sm">
      <Select id="corpus-source-file" label="Source file" value={file}
        options={(catalog.files ?? [file]).filter(Boolean).map(path => [path, path])}
        onChange={next => navigate({...route, file: next, scope: null})}/>
      <Select id="corpus-graph" label="Corpus graph" value={mode}
        options={[["end", "End-to-end"], ["scopes", "Between scopes"], ["types", "Types"]]}
        onChange={next => navigate({...route, graph: next})}/>
    </div>
    {error ? <p role="alert">{error.message}</p> : !graph ? <p role="status">Reading dependencies…</p>
      : mode === "end" ? <EndToEnd {...{id, file, graph, onGraph}}/>
        : compilerGraph && <DependencyDiagram key={mode} label={mode === "types" ? "Type dependencies" : "Scope dependencies"}
          flow={scopeFlow(compilerGraph, [], mode === "scopes" ? local : [])}/>}
    {graph && <CompilerExperiments {...{id, file, graph, corpora, onGraph}}
      scope={local.includes(route.scope) ? route.scope : local[0]}
      onScope={scope => navigate({...route, file, scope})}/>}
    <CorpusIndex id={id} files={catalog.files ?? []} onGraph={onGraph}/>
  </section>;
}

function saveSnapshot(key, name, facts) {
  const snapshot = {id: crypto.randomUUID(), name, facts};
  store(key, [...stored(key, []), snapshot]);
  return snapshot;
}

function Workspace({id, route, data, navigate, onOpen, results, workflows, space, replayImport}) {
  const [active, setActive] = useState(() => {
    const {demo, auto, example, request} = data;
    const saved = stored("draft:" + draftKey(route), {});
    return {demo, auto, example, route: request, ...replayInputs(demo, "answer-first:" + draftKey(route)),
      layout: "hierarchy", selected: demo.outcome, direction: "both",
      ...saved, revision: 1, revisionKind: "initial", editorRevision: 0};
  });
  const structure = route.tab === "structure";
  const graphFirst = useMedia(wideWorkspace);
  const control = useReplay(structure ? null : active, setActive);
  const update = useCallback(change => setActive(change), []);
  const [focus, setFocus] = useState(null);
  const [inspector, setInspector] = useState(false);
  const [diffOutput, setDiffOutput] = useState(null);
  const [trial, setTrial] = useState(null);
  const [inputsOpen, setInputsOpen] = useState(true);
  const [caseComparisons, setCaseComparisons] = useState([]);
  const [baselineName, setBaselineName] = useState("");
  const key = draftKey(route);
  const [opened, setOpened] = useAnswerDetails(key);
  const tool = route.tools;
  const setTool = tools => {
    navigate({...route, tab: "run", tools});
    if (tools !== "path") return;
    requestAnimationFrame(() => {
      const section = document.getElementById("scope-canvas");
      const main = section?.closest("main");
      if (!main) return;
      const answer = main.querySelector('[aria-label="Live answer"]');
      const space = answer?.getBoundingClientRect().height ?? 0;
      main.scrollBy(0, section.getBoundingClientRect().top - main.getBoundingClientRect().top - space - 16);
    });
  };
  const candidates = outputNodes(active.demo);
  const chosen = candidates.filter(node => route.outputs.includes(node.title));
  const outputs = chosen.length ? chosen : candidates.slice(0, 1);
  const output = (trial ? candidates : outputs).find(node => node.id === opened);
  const only = structure || tool === "inputs" || !outputs.length ? undefined
    : neededInputs(active.demo, outputs, control.issues.map(issue => issue.path));
  const snapshotKey = "snapshots:" + key;
  const initialKey = "initial:" + key;
  const activeCase = route.guided ? "guided" : route.example ?? "";
  const nativeAvailable = !route.guided || results?.scopes.some(item => item.file === route.file && item.scope === route.scope);
  const availableCases = results?.examples.filter(item => item.key === activeCase || item.scope === route.scope && item.file === route.file) ?? [];
  const snapshot = stored(snapshotKey, []).find(item => item.id === route.baseline);
  const firstFacts = useRef(stored(initialKey, null));
  const baselineFacts = snapshot?.facts ?? firstFacts.current;
  const baselineRequest = !structure && baselineFacts && JSON.stringify([active.route, baselineFacts]);
  const {data: selectedBaseline, error: baselineError} = useRequest(baselineRequest, () => api(active.route, {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(baselineFacts),
  }));
  useEffect(() => {
    if (!active.baseline || firstFacts.current) return;
    firstFacts.current = active.baseline.facts;
    store(initialKey, active.baseline.facts);
  }, [active.baseline, initialKey]);
  useEffect(() => {
    if (selectedBaseline) setActive(previous => ({...previous, baseline: selectedBaseline, pinned: Boolean(snapshot)}));
  }, [selectedBaseline, snapshot?.id]);
  useEffect(() => {
    const {values, layout, inputMode} = active;
    const edited = active.revisionKind === "edit" || stored("draft:" + key, {}).edited;
    store("draft:" + key, {values, layout, inputMode, edited});
  }, [key, active.values, active.layout, active.inputMode, active.revisionKind]);
  useEffect(() => {
    store("last-baseline:" + key, route.baseline);
  }, [key, route.baseline]);
  const scope = active.auto?.discovery.scope;
  const paths = space ? [space] : workflows.data?.paths ?? [];
  const configuredPaths = active.layout === "bags" && scope
    ? [...new Set(paths.flatMap(path => path.stages)
      .filter(stage => stage.scope === scope && (stage.file === active.auto.file || stage.file === active.auto.discovery.compiled_file))
      .flatMap(stage => stage.fact_paths ?? []))]
    : [];
  const summary = (node, evidence) => summarize(active.demo, active.auto, node, evidence);
  const focusInput = path => {
    setInputsOpen(true);
    const name = path.split(".", 1)[0];
    if (only && !only.has(name)) setTool("inputs");
    setFocus({path, name});
  };
  const select = node => {
    update(previous => ({...previous, selected: node}));
    setInspector(Boolean(node));
  };
  const inspect = node => {
    select(node);
    setTool("path");
  };
  const explain = (id, sample = null) => {
    setTrial(sample);
    setOpened(id);
    if (sample) {
      const {selected} = changedPath(active.demo, sample.baseline, sample.current, id);
      update(previous => ({...previous, selected}));
      setDiffOutput(id);
    } else {
      setDiffOutput(null);
    }
    requestAnimationFrame(() => document.getElementById("answer-reason")?.focus());
  };
  const pin = event => {
    event.preventDefault();
    if (!active.current || !baselineName.trim() || !control.canPin) return;
    const saved = saveSnapshot(snapshotKey, baselineName.trim(), active.current.facts);
    setBaselineName("");
    store("draft:" + key, {...stored("draft:" + key, {}), edited: false});
    setActive(previous => ({...previous, baseline: previous.current, pinned: true}));
    navigate({...route, baseline: saved.id});
  };
  const inspection = trial ? {...active, ...trial} : active;
  const graphOutput = candidates.find(node => node.title === route.graphOutput);
  const showingDiff = !structure && tool === "path" && diffOutput;
  const visibleGraph = showingDiff ? changedPath(active.demo, inspection.baseline, inspection.current, diffOutput).graph
    : graphOutput ? outputPath(active.demo, graphOutput.id) : active.demo;
  const selectedNode = visibleGraph.nodes.some(node => node.id === active.selected)
    ? active.selected : showingDiff ? diffOutput : graphOutput?.id;
  const inputRecords = new Map(active.demo.native ? Object.entries(inputProperties(active.demo.input_schema))
    .map(([field, schema]) => [field, recordSummary(active.demo.input_schema, schema)]) : []);
  const editor = only ? {...active, layout: "hierarchy"} : active;
  const inputEditor = !structure && <Disclosure key="inputs" title="Input editor" open={inputsOpen}
    onToggle={event => setInputsOpen(event.currentTarget.open)}>
    <Facts active={editor} {...{control, update, focus, configuredPaths, only}} corpus={id} onInput={focusInput} hidePin
      replayFiles={{target: route, ...replayImport}}/>
  </Disclosure>;
  const canvas = <section key="canvas" id="scope-canvas" tabIndex={-1} aria-label="Scope canvas" className="pf-v6-l-stack pf-m-gutter">
      {showingDiff ? <div>
        <Button onClick={() => setDiffOutput(null)}>Show full path</Button>
      </div> : candidates.length > 0 && <Select compact id="scope-graph-output" label="Focus graph on output"
        value={graphOutput?.title ?? ""} options={[["", "Show full graph"], ...candidates.map(node => [node.title, node.title])]}
        onChange={graphOutput => navigate({...route, graphOutput})}/>}
      <Graph graph={structure ? {...visibleGraph, static: true} : visibleGraph}
        label="Scope graph" layoutKey={JSON.stringify([route.corpus, route.file, route.scope])}
        computationSource={{corpus: id, file: active.auto?.file, scope: active.auto?.discovery.scope}}
        inputRecords={inputRecords} onNodeActivate={node => {
          if (!structure && inputRecords.get(node.field)) focusInput(node.field);
        }}
        selected={selectedNode} direction={active.direction} current={structure ? null : inspection.current}
        baseline={structure ? null : inspection.baseline} {...{summary}}
        onSelect={select} onDirectionChange={direction => update(previous => ({...previous, direction}))} roomy/>
    </section>;
  return <div className="pf-v6-l-stack pf-m-gutter">
    {!structure && <Answers {...{active, outputs, summary, explain, opened: trial ? null : opened}}/>}
    {!structure && output && inspection.current && <div id="answer-reason" tabIndex={-1}>
      {trial && <p>Comparison between two sampled inputs</p>}
      <Explanation active={inspection} {...{output, summary}} scopeKey={key}/>
    </div>}
    {(availableCases.length > 1 || nativeAvailable && availableCases.length === 1) && <div><Select id="scope-cases" label="Cases" value={activeCase}
      options={[...(nativeAvailable ? [["", "Scope inputs"]] : []), ...availableCases.map(item => [item.key, item.label])]}
      onChange={next => onOpen({...availableCases.find(item => item.key === next)?.target,
          file: route.file, scope: route.scope, tab: route.tab, outputs: route.outputs})}/></div>}
    {!structure && <p role="status">{control.status}</p>}
    {graphFirst ? [canvas, inputEditor] : [inputEditor, canvas]}
    {structure && <ScopeSignature demo={active.demo}/>}
    {inspector && <Inspector active={structure ? {...active, selected: selectedNode, current: null, baseline: null}
      : {...inspection, selected: selectedNode}}
      summary={summary} missing={control.missing} corpus={id} onSelect={node => {
        if (!visibleGraph.nodes.some(item => item.id === node)) {
          if (showingDiff) setDiffOutput(null);
          else navigate({...route, graphOutput: null});
        }
        select(node);
      }} onInput={structure ? undefined : focusInput} onUpstream={structure ? undefined : () => {
        setInputsOpen(true);
        update(previous => ({...previous, layout: "bags"}));
        requestAnimationFrame(() => document.getElementById("input-layout")?.focus());
      }}/>}
    {!structure && <>
      <section aria-label="Scope tools" className="pf-v6-l-stack pf-m-gutter">
        <Select id="answer-tools" label="More tools" value={tool === "path" ? "" : tool ?? ""}
          options={[["", "Choose a tool"], ["inputs", "Show all inputs"], ["calls", "Observed execution"],
            ["trace", "Raw trace"], ["compare", "Compare to baseline"], ["experiments", "Experiments"]]}
          onChange={setTool}/>
        {candidates.length > outputs.length && <Select id="add-output" label="Add another output" value=""
          options={[["", "Choose another output"], ...candidates.filter(node => !outputs.includes(node)).map(node => [node.title, node.title])]}
          onChange={next => {if (next) navigate({...route, outputs: [...outputs.map(node => node.title), next]});}}/>}
        {outputs.length > 1 && <div className="pf-v6-l-flex pf-m-gap-sm">{outputs.map(node =>
          <Button key={node.id} onClick={() => navigate({...route, outputs: outputs.filter(item => item !== node).map(item => item.title)})}>
            Remove {node.title}
          </Button>)}</div>}
        {tool === "calls" && <ObservedCalls calls={active.current?.calls}/>}
        {tool === "trace" && <section aria-label="Raw trace">
          {active.current ? <Code>{JSON.stringify(active.current.calls, null, 2)}</Code> : <p>Run the scope to see the recorded trace.</p>}
        </section>}
      </section>
    </>}
    {!structure && tool === "compare" && <section aria-label="Baselines" className="pf-v6-l-stack pf-m-gutter">
      <Select id="selected-baseline" label="Baseline" value={route.baseline ?? ""}
        options={[["", "Initial run"], ...stored(snapshotKey, []).map(item => [item.id, item.name])]}
        onChange={baseline => navigate({...route, baseline})}/>
      <form className="pf-v6-l-flex pf-m-align-items-flex-end pf-m-gap-sm" onSubmit={pin}>
        <div><label htmlFor="baseline-name">Baseline name</label>
          <span className="pf-v6-c-form-control"><input id="baseline-name" value={baselineName}
            onChange={event => setBaselineName(event.target.value)} required/></span></div>
        <button type="submit" className="pf-v6-c-button pf-m-secondary pf-m-small" disabled={!control.canPin || !baselineName.trim()}>Pin baseline</button>
      </form>
      {baselineError && <p role="alert">{baselineError.message}</p>}
      {route.baseline && !snapshot && <p role="status">That baseline is unavailable in this tab.</p>}
      {caseComparisons.length
        ? <CaseComparison active={active} cases={caseComparisons} onInspect={inspect} onInput={focusInput}/>
        : <ReplayComparison active={active} onInspect={inspect} onInput={focusInput}/>}
    </section>}
    {!structure && tool === "experiments" && <ReplayExperiments active={active} open onInput={focusInput}
      onTransition={(output, baseline, current) => explain(output, {baseline, current})} onInspect={item => {
      setCaseComparisons(previous => [...previous, {...item, id: crypto.randomUUID(), route: active.route}]);
      setTool("compare");
    }}/>}
  </div>;
}

async function loadScope(id, catalog, route) {
  if (route.guided) {
    const result = await api("/api/scenario/" + id);
    return {demo: {...catalog, ...result, nodes: catalog.nodes}, request: "/api/evaluate/" + id};
  }
  const [auto, example] = await Promise.all([
    prepareReplay(id, route.file, route.scope),
    route.example ? api("/api/examples/" + id + "?" + new URLSearchParams({case: route.example})) : null,
  ]);
  if (example && (example.file !== route.file || example.scope !== route.scope)) throw new Error("This case belongs to another scope.");
  return {demo: {...auto.discovery, native: true, defaults: example?.facts ?? auto.discovery.defaults}, auto,
    example, request: auto.route};
}

function indexCorpus(id, catalog) {
  return Promise.all([
    api("/api/outline/" + id),
    api("/api/examples/" + id).then(data => ({cases: data.cases}), error => ({cases: [], warning: error.message})),
  ]).then(([outline, {cases, warning}]) => {
    const examples = cases.map(item => ({...item, key: item.id, target: {file: item.file, scope: item.scope, example: item.id}}));
    if (catalog.scenario_available) {
      const file = catalog.scenario_entry ?? catalog.entry;
      examples.unshift({key: "guided", file, scope: catalog.scope, label: catalog.subtitle,
        target: {file, scope: catalog.scope, guided: true}});
    }
    return {...outline, examples, warning};
  });
}

function ScopeBreadcrumb({title, route, space, spaceRoute, onHome, onBrowse}) {
  const divider = <span className="pf-v6-c-breadcrumb__item-divider" aria-hidden="true">›</span>;
  return <nav aria-label="Breadcrumb" className="pf-v6-c-breadcrumb">
    <ol className="pf-v6-c-breadcrumb__list">
      <li className="pf-v6-c-breadcrumb__item pf-v6-u-text-wrap">
        <button type="button" className="pf-v6-c-breadcrumb__link" onClick={onHome}>{title}</button>
      </li>
      {space && <li className="pf-v6-c-breadcrumb__item pf-v6-u-text-wrap">
        {divider}<WorkspaceLink to={spaceRoute} onNavigate={onBrowse} className="pf-v6-c-breadcrumb__link">
          {space.label ?? space.id}
        </WorkspaceLink>
      </li>}
      <li className="pf-v6-c-breadcrumb__item pf-v6-u-text-wrap" aria-current="page">
        {divider}<span className="pf-v6-u-text-break-word">{route.file} / {route.scope}</span>
      </li>
    </ol>
  </nav>;
}

function App() {
  const [route, navigate] = useLocation();
  const [replay, setReplay] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(() => desktop.matches);
  useEffect(() => {
    const resize = () => setSidebarOpen(desktop.matches);
    desktop.addEventListener("change", resize);
    return () => desktop.removeEventListener("change", resize);
  }, []);
  const search = useRef(null);
  const findLink = useRef(null);
  const sidebarToggle = useRef(null);
  const main = useRef(null);
  const storage = useRef(new Map());
  const [query, setQuery] = useState("");
  const {data: corpora, error} = useRequest("corpora", () => api("/api/corpora"));
  const id = Object.hasOwn(corpora ?? {}, route.corpus) ? route.corpus : Object.keys(corpora ?? {})[0];
  const catalog = corpora?.[id];
  const index = useRequest(id, () => {
    if (!storage.current.has(id)) storage.current.set(id, indexCorpus(id, catalog).catch(error => {
      storage.current.delete(id);
      throw error;
    }));
    return storage.current.get(id);
  });
  const resolved = {...route, corpus: id};
  if (catalog && resolved.guided) {
    resolved.file ??= catalog.scenario_entry ?? catalog.entry;
    resolved.scope ??= catalog.scope;
  }
  if (!route.browse && !route.analysis && route.tab === "structure" && !resolved.scope) {
    const firstScope = index.data?.scopes.find(item => !resolved.file || item.file === resolved.file);
    resolved.file ??= firstScope?.file;
    resolved.scope = firstScope?.scope;
  }
  const scopeKey = catalog && !route.browse && !route.analysis && (resolved.guided || resolved.file && resolved.scope) ? draftKey(resolved) : null;
  const workflows = useRequest(catalog?.configured_workflows && (route.browseSpaces || scopeKey) ? id : null,
    () => api("/api/workflow/" + id));
  const space = workflows.data?.paths.find(path => path.id === route.space);
  const inSpace = target => space?.stages.some(stage => stage.file === target.file && stage.scope === target.scope);
  const activeSpace = inSpace(resolved) ? space : undefined;
  const spaceRoute = {corpus: id, browse: true, browseSpaces: true, space: space?.id, stage: route.stage, filter: route.filter};
  const opened = useRequest(scopeKey, () => loadScope(id, catalog, resolved));
  const [recents, setRecents] = useState(() => stored("recent", []));
  const onOpen = next => {
    const sameScope = scopeKey && next.file === resolved.file && next.scope === resolved.scope;
    const target = {corpus: id, file: next.file, scope: next.scope, example: next.example, guided: next.guided,
      outputs: next.outputs, tools: next.tools, tab: next.tab ?? "run", stage: next.stage ?? (sameScope ? route.stage : null), filter: route.filter,
      space: next.space ?? (sameScope || inSpace(next) ? route.space : null)};
    const identity = draftKey(target);
    const list = [target, ...recents.filter(item => draftKey(item) !== identity)].slice(0, 8);
    setRecents(list);
    store("recent", list);
    navigate({...target, baseline: stored("last-baseline:" + identity, null)});
    main.current?.focus();
    main.current?.scrollTo(0, 0);
    main.current?.parentElement?.scrollTo(0, 0);
  };
  const onHome = () => {setQuery(""); navigate({corpus: id});};
  const onBrowse = (target = {corpus: id, browse: true}) => {
    navigate({...target, filter: route.filter});
    main.current?.focus();
    main.current?.scrollTo(0, 0);
    main.current?.parentElement?.scrollTo(0, 0);
  };
  const onFind = () => {
    if (scopeKey || route.browse || route.analysis) navigate({corpus: id, filter: route.filter});
    if (!desktop.matches) setSidebarOpen(false);
    requestAnimationFrame(() => search.current?.focus());
  };
  useFind(onFind);
  const recent = recents.filter(item => item.corpus === id);
  const onSidebar = (target, replace = false) => {
    navigate(target, replace);
    if (!replace && !desktop.matches) {
      setSidebarOpen(false);
      main.current?.focus();
    }
  };
  const openScope = target => {
    if (!Object.hasOwn(corpora, target.corpus)) return false;
    navigate({...target, tab: "run", tools: "inputs"});
    main.current?.scrollTo(0, 0);
    return true;
  };
  return <div className="pf-v6-c-page">
    <div className="pf-v6-c-skip-to-content"><a className="pf-v6-c-button pf-m-primary" href="#main-content">Skip to content</a></div>
    <Masthead {...{id, corpora, onHome, sidebarOpen, sidebarToggle}}
      toggleSidebar={() => setSidebarOpen(open => !open)}
      onCorpus={corpus => {setQuery(""); navigate({corpus, browse: route.browse,
        browseSpaces: route.browseSpaces && corpora[corpus].configured_workflows});}}/>
    {catalog && <ExplorerSidebar {...{id, catalog, route, resolved, onOpen, onFind, findLink, scopeKey}}
      index={index.data} open={sidebarOpen} onNavigate={onSidebar}/>}
    <div className="pf-v6-c-page__main-container" onClick={() => {if (!desktop.matches) setSidebarOpen(false);}}>
      <main ref={main} id="main-content" className="pf-v6-c-page__main" tabIndex={-1}>
        <section className="pf-v6-c-page__main-section">
          {catalog ? <div className="pf-v6-l-stack pf-m-gutter">
            {scopeKey && <ScopeBreadcrumb title={catalog.title} route={resolved} space={activeSpace}
              {...{spaceRoute, onHome, onBrowse}}/>}
            {!route.browse && !route.analysis && recent.length > 0 && <div><Select id="recent-scopes" label="Recent scopes" value=""
              options={[["", "Choose a recent scope"], ...recent.map(item => [draftKey(item), item.scope + (stored("draft:" + draftKey(item), {}).edited ? " · Draft" : "")])]}
              onChange={key => {const target = recent.find(item => draftKey(item) === key); if (target) onOpen(target);}}/></div>}
            {route.analysis ? <CorpusAnalysis {...{id, catalog, route, corpora, navigate, onOpen}}/>
              : route.browse ? <CorpusBrowse key={id} {...{id, catalog, route, onOpen, onBrowse, workflows}} {...index}/>
              : !scopeKey ? <CorpusHome {...{id, catalog, query, setQuery, onOpen}} {...index}
              searchRef={search} returnFocus={() => (sidebarOpen ? findLink : sidebarToggle).current?.focus()}/>
              : opened.error ? <div role="alert"><p>Scope unavailable</p><Code>{opened.error.message}</Code></div>
                : !opened.data ? <p role="status">Reading the scope from Catala…</p>
                  : <Workspace key={scopeKey} {...{id, navigate, onOpen, workflows}} route={resolved}
                    replayImport={{replay, setReplay, openScope}}
                    data={opened.data} results={index.data} space={activeSpace}/>}
          </div> : <p role="status">{error?.message ?? (corpora ? "No Catala corpora found." : "Loading corpora…")}</p>}
        </section>
      </main>
    </div>
  </div>;
}

createRoot(document.getElementById("root")).render(<App/>);
