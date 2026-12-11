import {useEffect, useMemo, useRef, useState} from "react";
import {api} from "./api.js";
import {useRequest} from "./browser-views.jsx";
import {Button, Code, Disclosure} from "./ui.jsx";
import {CorpusIndex} from "./corpus-index.jsx";
import {store, stored, workspaceUrl} from "./workspace-state.mjs";

export function WorkspaceLink({to, onNavigate, ...props}) {
  return <a {...props} href={workspaceUrl(to)} onClick={event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(to);
  }}/>;
}

function lookup(index, query) {
  const paths = query.toLocaleLowerCase().trim().split(/\s+/);
  const matches = text => paths.every(part => text.toLocaleLowerCase().includes(part));
  const results = index.scopes.flatMap(item => item.outputs
    .filter(output => matches([output, item.scope, item.file].join(" ")))
    .map(output => ({...item, output, target: {file: item.file, scope: item.scope, outputs: [output]}})));
  const examples = index.examples.filter(item => matches([item.label, item.scope, item.file].join(" ")));
  const files = query.trim() ? index.files.filter(file => matches(file)) : [];
  return {results, examples, files};
}

function Preview({id, file, line}) {
  const params = new URLSearchParams({file, line: String(line)});
  const {data, error} = useRequest(params.toString(), () => api(`/api/source/${id}?${params}`));
  return data ? <Code>{data.text}</Code> : <p>{error?.message ?? "Reading source…"}</p>;
}

function SourcePreview(props) {
  const [open, setOpen] = useState(false);
  return <Disclosure title="Preview source" onToggle={event => setOpen(event.currentTarget.open)}>
    {open && <Preview {...props}/>}
  </Disclosure>;
}

function useExpansion(key) {
  const [open, setOpen] = useState(() => key ? stored(key, false) : false);
  return [open, event => {
    const next = event.currentTarget.open;
    setOpen(next);
    if (key) store(key, next);
  }];
}

function FileScopes({id, file, onOpen, inTree = false}) {
  const [open, toggle] = useExpansion(inTree ? JSON.stringify(["browse-file", id, file]) : null);
  const {data, error} = useRequest(open ? file : null,
    () => api(`/api/scenarios/${id}?${new URLSearchParams({file})}`));
  return <Disclosure title={inTree ? file.split("/").at(-1) : file} open={open} onToggle={toggle}>
    {!data ? <p>{error?.message ?? "Reading scopes…"}</p> : data.scopes.length
      ? <ul className="pf-v6-c-list">{data.scopes.map(scope => <li key={scope}>
        <Button variant="link" onClick={() => onOpen({file, scope})}>{scope}</Button>
      </li>)}</ul> : <p>No replayable scopes in this file.</p>}
  </Disclosure>;
}

const browsePageSize = 30;

function sourceTree(files) {
  const root = {folders: new Map(), files: []};
  for (const file of files) {
    let parent = root;
    for (const name of file.split("/").slice(0, -1)) {
      if (!parent.folders.has(name)) parent.folders.set(name, {folders: new Map(), files: []});
      parent = parent.folders.get(name);
    }
    parent.files.push(file);
  }
  return root;
}

function SourceFolder({id, name, path, branch, onOpen}) {
  const [open, toggle] = useExpansion(JSON.stringify(["browse-folder", id, path]));
  return <Disclosure title={name} open={open} onToggle={toggle}>
    {open && <SourceEntries {...{id, path, branch, onOpen}}/>}
  </Disclosure>;
}

function SourceEntries({id, path = "", branch, onOpen}) {
  const [limit, setLimit] = useState(browsePageSize);
  const folders = [...branch.folders];
  const count = folders.length + branch.files.length;
  return <ul className="pf-v6-c-list pf-m-plain pf-v6-u-pl-md">
    {folders.slice(0, limit).map(([name, child]) => <li key={"folder:" + name}>
      <SourceFolder {...{id, name, onOpen}} path={path + name + "/"} branch={child}/>
    </li>)}
    {branch.files.slice(0, Math.max(0, limit - folders.length)).map(file => <li key={file}>
      <FileScopes {...{id, file, onOpen}} inTree/>
    </li>)}
    {count > limit && <li><Button onClick={() => setLimit(limit + browsePageSize)}>Show more sources</Button></li>}
  </ul>;
}

function SpaceStages({id, space, selected, onBrowse, onOpen}) {
  const current = useRef(null);
  useEffect(() => {
    current.current?.scrollIntoView({block: "nearest"});
  }, [selected]);
  return <ol className="pf-v6-c-list pf-v6-l-stack pf-m-gutter" aria-label="Ordered stages">
    {space.stages.map((stage, index) => {
      const next = space.stages[index + 1];
      const scope = {corpus: id, file: stage.file, scope: stage.scope, space: space.id, stage: stage.id};
      const target = {corpus: id, browse: true, browseSpaces: true, space: space.id, stage: stage.id};
      return <li key={stage.id} ref={stage.id === selected ? current : null} className="pf-v6-u-text-break-word">
        <h3 className="pf-v6-c-title pf-m-lg">
          <WorkspaceLink to={target} onNavigate={onBrowse} aria-current={stage.id === selected ? "step" : undefined}>
            {stage.label ?? stage.id}
          </WorkspaceLink>
        </h3>
        {(stage.file || stage.scope) && <p>{[stage.file, stage.scope].filter(Boolean).join(" / ")}</p>}
        {stage.kind && <p>{stage.kind}</p>}
        {stage.fact_paths?.length > 0 && <p>Fact paths · {stage.fact_paths.join(", ")}</p>}
        {stage.file && stage.scope ? <div className="pf-v6-l-flex pf-m-gap-sm">
          <WorkspaceLink to={{...scope, tab: "structure"}} onNavigate={onOpen} className="pf-v6-c-button pf-m-link pf-m-small">
            Open scope graph
          </WorkspaceLink>
          <WorkspaceLink to={scope} onNavigate={onOpen} className="pf-v6-c-button pf-m-link pf-m-small">
            Open simulation
          </WorkspaceLink>
        </div> : <p>Scope unavailable</p>}
        {next && <p>Handoff to {next.label ?? next.id}</p>}
      </li>;
    })}
  </ol>;
}

function Spaces({id, route, onBrowse, onOpen, workflows}) {
  const browse = {corpus: id, browse: true, browseSpaces: true};
  if (workflows.error) return <p role="alert">{workflows.error.message}</p>;
  if (!workflows.data) return <p role="status">Reading spaces…</p>;
  const paths = workflows.data.paths;
  const space = paths.find(item => item.id === route.space);
  return space ? <section className="pf-v6-l-stack pf-m-gutter" aria-label={space.label ?? space.id}>
    <div><WorkspaceLink to={browse} onNavigate={onBrowse}>All spaces</WorkspaceLink></div>
    <h2 className="pf-v6-c-title pf-m-xl pf-v6-u-text-break-word">{space.label ?? space.id}</h2>
    {space.stages.length ? <SpaceStages {...{id, space, onBrowse, onOpen}} selected={route.stage}/> : <p>No stages configured.</p>}
  </section> : <>
    {route.space && <p role="alert">This space is unavailable.</p>}
    {paths.length ? <ul className="pf-v6-c-list">{paths.map(item => <li key={item.id}>
      <WorkspaceLink to={{...browse, space: item.id}} onNavigate={onBrowse} className="pf-v6-u-text-break-word">
        {item.label ?? item.id}
      </WorkspaceLink>
    </li>)}</ul> : <p>No spaces configured.</p>}
  </>;
}

export function CorpusBrowse({id, catalog, route, data, error, onBrowse, onOpen, workflows}) {
  const tree = useMemo(() => sourceTree(data?.files ?? []), [data?.files]);
  const showSpaces = catalog.configured_workflows && route.browseSpaces;
  return <section aria-label="Browse corpus" className="pf-v6-l-stack pf-m-gutter">
    <h1 className="pf-v6-c-title pf-m-2xl">Browse {catalog.title}</h1>
    {catalog.configured_workflows && <nav aria-label="Browse by" className="pf-v6-c-nav pf-m-horizontal">
      <ul className="pf-v6-c-nav__list">{[[false, "Files"], [true, "Spaces"]].map(([browseSpaces, label]) => {
        const current = Boolean(showSpaces) === browseSpaces;
        const target = {corpus: id, browse: true, browseSpaces, space: browseSpaces ? route.space : null};
        return <li className="pf-v6-c-nav__item" key={label}>
          <WorkspaceLink to={target} onNavigate={onBrowse} className={`pf-v6-c-nav__link${current ? " pf-m-current" : ""}`}
            aria-current={current ? "page" : undefined}>{label}</WorkspaceLink>
        </li>;
      })}</ul>
    </nav>}
    {showSpaces ? <Spaces {...{id, route, onBrowse, onOpen, workflows}}/> : <>
      <p>Open a folder or source file to explore its scopes.</p>
      {error ? <p role="alert">{error.message}</p>
        : !data ? <p role="status">Reading corpus sources…</p>
          : data.files.length ? <SourceEntries id={id} branch={tree} onOpen={onOpen}/>
            : <p>No source files to browse.</p>}
    </>}
  </section>;
}

export function CorpusHome({id, data, error, query, setQuery, onOpen, searchRef, returnFocus}) {
  const [limit, setLimit] = useState(30);
  const {results, examples, files} = lookup(data ?? {scopes: [], examples: [], files: []}, query);
  const isSearching = Boolean(query.trim());
  const shown = results.slice(0, limit);
  const pendingSearch = useRef(null);
  const findMatch = () => {
    const name = query.trim().toLocaleLowerCase();
    const exact = results.filter(item => item.output.toLocaleLowerCase() === name);
    if (exact.length === 1) onOpen(exact[0].target);
    else if (results.length === 1 && !examples.length) onOpen(results[0].target);
    else if (examples.length === 1 && !results.length) onOpen(examples[0].target);
  };
  useEffect(() => {
    if (data && pendingSearch.current === query) {
      pendingSearch.current = null;
      findMatch();
    }
  }, [data, query]);
  return <section aria-label="Answer search" className="pf-v6-l-stack pf-m-gutter">
    <h1 className="pf-v6-c-title pf-m-2xl">What do you want to calculate?</h1>
    <form className="pf-v6-l-stack" onSubmit={event => {
      event.preventDefault();
      if (data) findMatch();
      else pendingSearch.current = query;
    }}>
      <label htmlFor="find-corpus">Find an output</label>
      <span className="pf-v6-c-form-control">
        <input ref={searchRef} id="find-corpus" type="search" value={query} placeholder="Output, scope, file, or case"
          onChange={event => {setLimit(30); setQuery(event.target.value);}}
          onKeyDown={event => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
            if (event.key === "Escape") returnFocus();
          }}/>
      </span>
    </form>
    {error && <p role="alert">{error.message}</p>}
    {!data && !error && <p role="status">Finding outputs and cases…</p>}
    {data?.warning && <p role="status">{data.warning}</p>}
    {shown.length > 0 && <div className="pf-v6-c-scroll-inner-wrapper">
      <table className="pf-v6-c-table pf-m-compact pf-m-grid-md" aria-label="Available outputs">
        <thead><tr>{["Output", "Computed by", "Source"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{shown.map(item => <tr key={JSON.stringify([item.file, item.scope, item.output])}>
          <th scope="row"><Button variant="link" onClick={() => onOpen(item.target)}>{item.output}</Button></th>
          <td data-label="Computed by">{item.scope}</td>
          <td data-label="Source" className="pf-v6-u-text-break-word">{item.file}<SourcePreview id={id} file={item.file} line={item.line}/></td>
        </tr>)}</tbody>
      </table>
    </div>}
    {results.length > limit && <div><Button onClick={() => setLimit(limit + 30)}>Show more outputs</Button></div>}
    {examples.length > 0 && <section aria-label="Answered examples" className="pf-v6-l-stack pf-m-gutter">
      <h2 className="pf-v6-c-title pf-m-xl">Answered examples</h2>
      <div className="pf-v6-l-gallery pf-m-gutter">{examples.map(item => <article key={item.key} className="pf-v6-c-card pf-m-compact">
        <div className="pf-v6-c-card__body"><Button variant="link" onClick={() => onOpen(item.target)}>{item.label}</Button>
          <p className="pf-v6-u-text-break-word">{item.scope}</p></div>
      </article>)}</div>
    </section>}
    {files.length > 0 && <Disclosure title="Matching files">
      {files.slice(0, limit).map(file => <FileScopes key={file} {...{id, file, onOpen}}/>)}
      {files.length > limit && <Button onClick={() => setLimit(limit + 30)}>Show more files</Button>}
    </Disclosure>}
    {data && !isSearching && <CorpusIndex id={id} files={data.files} onGraph={(file, scope) => onOpen({file, scope})}/>}
    {data && !shown.length && !examples.length && !files.length && <p>No matching outputs or cases.</p>}
  </section>;
}

export function useFind(open) {
  const opener = useRef(open);
  useEffect(() => {opener.current = open;}, [open]);
  useEffect(() => {
    const find = event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        opener.current();
      }
    };
    window.addEventListener("keydown", find);
    return () => window.removeEventListener("keydown", find);
  }, []);
}
