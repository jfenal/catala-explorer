import {useId, useState} from "react";
import {matchColumns, spreadsheetRows} from "./spreadsheet.mjs";
import {Button, Disclosure, identifierLabel, Select} from "./ui.jsx";

export function SpreadsheetPaste({columns, convert, onAppend}) {
  const id = useId();
  const [text, setText] = useState("");
  const [hasHeadings, setHasHeadings] = useState(true);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const keys = columns.map(([key]) => key);
  const prepare = () => {
    setError("");
    setPreview(null);
    try {
      const parsed = spreadsheetRows(text);
      const rows = hasHeadings ? parsed.slice(1) : parsed;
      if (!rows.length) throw new Error("Paste at least one data row.");
      const width = parsed.reduce((longest, row) => Math.max(longest, row.length), 0);
      const headings = Array.from({length: width}, (_, index) => hasHeadings ? parsed[0][index]?.trim() : "");
      const mapping = hasHeadings ? matchColumns(headings.map(heading => heading ?? ""), keys)
        : headings.map((_, index) => keys[index] ?? "");
      setPreview({rows, headings, mapping});
    } catch (problem) {
      setError(problem.message);
    }
  };
  const selected = preview?.mapping.filter(Boolean) ?? [];
  const duplicate = new Set(selected).size !== selected.length;
  const issues = [];
  const rows = preview && !duplicate ? preview.rows.map((row, index) => Object.fromEntries(preview.mapping.flatMap((field, position) => {
    const raw = row[position];
    if (!field || raw === undefined || !raw.trim()) return [];
    const {value, message} = convert(field, raw);
    if (message) issues.push({row: index + 1, field, message});
    return [[field, value]];
  }))) : [];
  const options = [["", "Skip column"], ...keys.map(key => [key, identifierLabel(key)])];
  return <Disclosure title="Paste spreadsheet rows">
    <div className="pf-v6-l-stack pf-m-gutter">
      <label htmlFor={id}>Spreadsheet cells (tab-separated or CSV)</label>
      <span className="pf-v6-c-form-control">
        <textarea id={id} rows={4} value={text} onChange={event => {
          setText(event.target.value);
          setPreview(null);
          setError("");
        }}/>
      </span>
      <div className="pf-v6-c-check">
        <input id={`${id}-headings`} className="pf-v6-c-check__input" type="checkbox" checked={hasHeadings}
          onChange={event => {setHasHeadings(event.target.checked); setPreview(null); setError("");}}/>
        <label htmlFor={`${id}-headings`} className="pf-v6-c-check__label">First row contains column headings</label>
      </div>
      <div><Button onClick={prepare} disabled={!text.trim()}>Preview paste</Button></div>
      {error && <p role="alert">{error}</p>}
      {preview && <div className="pf-v6-l-stack pf-m-gutter">
        <p>Map {preview.rows.length} {preview.rows.length === 1 ? "row" : "rows"} to the input table.</p>
        <div className="pf-v6-l-gallery pf-m-gutter">
          {preview.headings.map((heading, index) => <Select compact key={index} id={`${id}-column-${index}`}
            label={heading || `Column ${index + 1}`} {...{options}} value={preview.mapping[index]}
            onChange={key => setPreview({...preview, mapping: preview.mapping.with(index, key)})}/>)}
        </div>
        {duplicate && <p role="alert">Map each input field to one column.</p>}
        {issues.length > 0 && <div role="alert">
          <p>Correct {issues.length} {issues.length === 1 ? "cell" : "cells"} before adding rows.</p>
          <ul className="pf-v6-c-list">{issues.slice(0, 5).map(({row, field, message}) =>
            <li key={JSON.stringify([row, field])}>Row {row}, {identifierLabel(field)}. {message}</li>)}</ul>
        </div>}
        <div><Button variant="primary" disabled={!selected.length || duplicate || !!issues.length} onClick={() => {
          onAppend(rows);
          setText("");
          setPreview(null);
        }}>Append {preview.rows.length} {preview.rows.length === 1 ? "row" : "rows"}</Button></div>
      </div>}
    </div>
  </Disclosure>;
}
