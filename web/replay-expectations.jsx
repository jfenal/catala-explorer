import {useId, useState} from "react";
import {displayPath} from "./replay-comparison.mjs";
import {outputAt, replayResults} from "./replay-file.mjs";
import {Button, Code, Select} from "./ui.jsx";

export function ExpectationPicker({outputs, paths, setPaths}) {
  const id = useId();
  const [path, setPath] = useState([]);
  const levels = [];
  let value = outputs;
  for (let depth = 0; value && typeof value === "object"; depth += 1) {
    const keys = Array.isArray(value) ? value.map((_, index) => index) : Object.keys(value);
    if (!keys.length) break;
    levels.push({
      label: depth === 0 ? "Expected output" : `Field in ${displayPath(path.slice(0, depth))}`,
      options: [["", depth === 0 ? "Choose an output" : "Check the whole value"],
        ...keys.map(key => [JSON.stringify(key), typeof key === "number" ? `Item ${key + 1}` : key])],
    });
    if (depth >= path.length || !Object.hasOwn(value, path[depth])) break;
    value = value[path[depth]];
  }
  const selected = path.length > 0 && outputAt(outputs, path) !== undefined;
  const pathKey = JSON.stringify(path);
  return <div className="pf-v6-l-stack pf-m-gutter">
    <div className="pf-v6-l-flex pf-m-align-items-flex-end pf-m-gap-sm">
      {levels.map(({label, options}, index) => <Select compact key={label} id={`${id}-${index}`} {...{label, options}}
        value={JSON.stringify(path[index])} onChange={choice => setPath([
          ...path.slice(0, index), ...(choice ? [JSON.parse(choice)] : []),
        ])}/>)}
      {levels.length > 0 && <Button disabled={!selected || paths.some(item => JSON.stringify(item) === pathKey)}
        onClick={() => setPaths([...paths, path])}>Add expected output</Button>}
    </div>
    {paths.length > 0 && <ul className="pf-v6-c-list">
      {paths.map(path => <li key={JSON.stringify(path)}>
        {displayPath(path)}{" "}
        <Button variant="link" aria-label={`Remove expectation for ${displayPath(path)}`}
          onClick={() => setPaths(paths.filter(item => item !== path))}>Remove</Button>
      </li>)}
    </ul>}
  </div>;
}

function revisionText(provenance) {
  if (!provenance?.revision) return "Unavailable";
  return provenance.revision.slice(0, 12) + (provenance.working_tree_dirty ? " (working tree edited)" : "");
}

export function ReplayExpectations({replay, outputs, provenance, matchesInputs, failed}) {
  const id = useId();
  const results = matchesInputs && outputs ? replayResults(replay.expectations, outputs) : null;
  const passed = results?.filter(result => !result.changes.length).length;
  const summary = results ? `${passed} of ${results.length} expectations passed`
    : !matchesInputs ? "Restore the replay inputs to check expectations."
      : failed ? "Catala could not check the expectations." : "Waiting for Catala to check expectations…";
  const saved = replay.provenance;
  return <section aria-labelledby={id} className="pf-v6-l-stack pf-m-gutter">
    <h3 id={id} className="pf-v6-c-title pf-m-lg">Replay expectations</h3>
    <p role="status">{summary}</p>
    {results && <>
      <dl>
        <dt>Saved run</dt>
        <dd>Revision {revisionText(saved)} · Catala {saved?.compiler_version ?? "unavailable"}</dd>
        <dt>Current run</dt>
        <dd>Revision {revisionText(provenance)} · Catala {provenance?.compiler_version ?? "unavailable"}</dd>
      </dl>
      <ul className="pf-v6-c-list">{results.map(({path, changes}) =>
        <li key={JSON.stringify(path)}>{displayPath(path)} · {changes.length ? "Changed" : "Passed"}</li>)}</ul>
      {passed !== results.length && <div className="pf-v6-c-scroll-inner-wrapper">
        <table className="pf-v6-c-table pf-m-compact" aria-label="Changed output fields">
          <thead><tr><th scope="col">Output path</th><th scope="col">Expected</th><th scope="col">Actual</th></tr></thead>
          <tbody>{results.flatMap(({path, changes}) => changes.map(change => <tr key={JSON.stringify([path, change.path])}>
            <th scope="row">{displayPath(change.path)}</th>
            <td><Code>{change.baseline === undefined ? "Missing" : JSON.stringify(change.baseline, null, 2)}</Code></td>
            <td><Code>{change.current === undefined ? "Missing" : JSON.stringify(change.current, null, 2)}</Code></td>
          </tr>))}</tbody>
        </table>
      </div>}
    </>}
  </section>;
}
