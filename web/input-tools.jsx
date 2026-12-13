import {useEffect, useId, useLayoutEffect, useRef, useState} from "react";
import {decodeReplay, encodeReplay, outputAt, sameReplayScope} from "./replay-file.mjs";
import {ExpectationPicker} from "./replay-expectations.jsx";
import {Button, Code, Disclosure, inputGrid} from "./ui.jsx";

function mountedPaths(form) {
  return [...new Set([...form.current.querySelectorAll("[data-input-path]")].map(element => element.dataset.inputPath))];
}

export function ConfiguredFacts({form, values, layout, paths, onInput}) {
  const [available, setAvailable] = useState([]);
  useLayoutEffect(() => { setAvailable(mountedPaths(form)); }, [form, values, layout]);
  const matches = path => {
    const candidates = available.filter(candidate => candidate === path || candidate.endsWith("." + path));
    return candidates.length === 1 ? candidates[0] : null;
  };
  return <Disclosure title="Configured facts" open>
    <ul className="pf-v6-c-list pf-m-plain">{paths.map(path => {
      const match = matches(path);
      return <li key={path}>{match ? <Button variant="link" onClick={() => onInput(match)}>{path}</Button> : path}</li>;
    })}</ul>
  </Disclosure>;
}

export function InputTools({form, values, layout, payload, onInput, layoutControl}) {
  const [query, setQuery] = useState("");
  const [paths, setPaths] = useState([]);
  const needle = query.trim().toLocaleLowerCase();
  useLayoutEffect(() => {
    if (!needle) return;
    setPaths(mountedPaths(form));
  }, [needle, form, values, layout]);
  const matches = needle ? paths.filter(path => path.toLocaleLowerCase().includes(needle)) : [];
  return <>
    <div className={inputGrid}>
      <div className="pf-v6-l-stack">
        <label htmlFor="find-input-field">Find an input</label>
        <span className="pf-v6-c-form-control">
          <input id="find-input-field" type="search" value={query} onChange={event => setQuery(event.target.value)}
            placeholder="Search field names and paths"/>
        </span>
      </div>
      {layoutControl}
      {needle && <div className="pf-v6-l-grid__item pf-m-12-col">
        {matches.length ? <ul className="pf-v6-c-list pf-m-plain">
          {matches.slice(0, 12).map(path => <li key={path}>
            <Button variant="link" onClick={() => onInput(path)}>{path}</Button>
          </li>)}
        </ul> : <p>No matching inputs in this layout.</p>}
        {matches.length > 12 && <small>{matches.length - 12} more matches. Narrow your search to see them.</small>}
      </div>}
    </div>
    <Disclosure title="Preview Catala inputs">
      {payload ? <Code>{JSON.stringify(payload, null, 2)}</Code> : <p>Correct the JSON syntax to preview the payload.</p>}
    </Disclosure>
  </>;
}

export function ReplayFiles({target, replay, setReplay, openScope, facts, fields, onApply, outputs, provenance}) {
  const id = useId();
  const pending = useRef(0);
  const [message, setMessage] = useState("");
  const [paths, setPaths] = useState([]);
  useEffect(() => () => {pending.current += 1;}, []);
  const matches = replay && sameReplayScope(replay.target, target);
  const available = new Set(fields.map(field => field.id));
  const unknown = matches ? Object.keys(replay.facts).filter(key => !available.has(key)) : [];
  const expectations = paths.map(path => ({path, value: outputAt(outputs, path)}));
  const ready = expectations.every(({value}) => value !== undefined);
  const exportInputs = () => {
    const blob = new Blob([encodeReplay(target, facts, expectations, provenance)], {type: "application/json"});
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${target.scope.replace(/[^\p{L}\p{N}_.-]+/gu, "-")}.replay.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const readFile = async event => {
    const [file] = event.target.files;
    if (!file) return;
    event.target.value = "";
    const request = ++pending.current;
    setMessage("");
    setReplay(null);
    try {
      const replay = decodeReplay(await file.text());
      if (request === pending.current) setReplay(replay);
    } catch (error) {
      if (request === pending.current) setMessage(error instanceof SyntaxError ? "The replay file contains invalid JSON." : error.message);
    }
  };
  return <div className="pf-v6-l-stack pf-m-gutter">
    {(outputs || paths.length > 0) && <Disclosure title="Expected outputs">
      <ExpectationPicker {...{outputs, paths, setPaths}}/>
      {!ready && <p>Run the current inputs successfully before exporting these expectations.</p>}
    </Disclosure>}
    <div><Button onClick={exportInputs} disabled={!facts || !ready}>Export replay file</Button></div>
    <div>
      <label htmlFor={id}>Import replay file</label>
      <input id={id} type="file" accept=".json,application/json" onChange={readFile}/>
    </div>
    {message && <p role="status">{message}</p>}
    {replay && <div className="pf-v6-l-stack pf-m-gutter">
      <p>{replay.target.scope} · {replay.target.corpus} / {replay.target.file} · {Object.keys(replay.facts).length} inputs</p>
      {replay.expectations && <p>{replay.expectations.length} saved output {replay.expectations.length === 1 ? "expectation" : "expectations"}</p>}
      {unknown.length > 0 && <p role="alert">This scope has no inputs named {unknown.join(", ")}.</p>}
      <div className="pf-v6-l-flex pf-m-gap-sm">
        {matches ? <Button variant="primary" disabled={!!unknown.length} onClick={() => {
          onApply(replay);
          setReplay(null);
          setMessage("Replay inputs loaded.");
        }}>Replace current inputs</Button>
          : <Button onClick={() => {
            if (!openScope(replay.target)) setMessage("The replay corpus is unavailable in this Explorer.");
          }}>Open replay scope</Button>}
        <Button onClick={() => {setReplay(null); setMessage("");}}>Cancel import</Button>
      </div>
    </div>}
  </div>;
}
