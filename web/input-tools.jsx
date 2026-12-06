import {useLayoutEffect, useState} from "react";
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
