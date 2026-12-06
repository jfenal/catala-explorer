import {useEffect, useId, useRef, useState} from "react";
import {api} from "./api.js";
import {Button, Disclosure} from "./ui.jsx";

const batchSize = 20;
const batchDeadline = 90000;

function Search({label, value, disabled, onChange}) {
  const id = useId();
  return <div className="pf-v6-l-stack">
    <label htmlFor={id}>{label}</label>
    <span className="pf-v6-c-form-control">
      <input id={id} type="search" value={value} disabled={disabled} onChange={event => onChange(event.target.value)}/>
    </span>
  </div>;
}

function downloadIndex(corpus, records) {
  const contents = JSON.stringify({corpus, files: records}, null, 2) + "\n";
  const url = URL.createObjectURL(new Blob([contents], {type: "application/json"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = "catala-corpus-index.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function CorpusIndex({id, files, onGraph}) {
  const [fileQuery, setFileQuery] = useState("");
  const [indexQuery, setIndexQuery] = useState("");
  const [records, setRecords] = useState([]);
  const [job, setJob] = useState(null);
  const [notice, setNotice] = useState("");
  const controller = useRef(null);
  const completed = new Set(records.map(record => record.file));
  const matching = files.filter(file => file.toLocaleLowerCase().includes(fileQuery.trim().toLocaleLowerCase()));
  const pending = matching.filter(file => !completed.has(file));
  const queued = pending.slice(0, batchSize);
  const query = indexQuery.trim().toLocaleLowerCase();
  const results = records.flatMap(record => {
    if (record.file.toLocaleLowerCase().includes(query)) return [record];
    const scopes = record.scopes?.filter(scope => scope.toLocaleLowerCase().includes(query));
    return scopes?.length ? [{...record, scopes}] : [];
  });

  useEffect(() => () => {
    const active = controller.current;
    controller.current = null;
    active?.abort();
  }, []);

  const run = async () => {
    if (controller.current || !queued.length) return;
    const request = new AbortController();
    controller.current = request;
    const timeout = setTimeout(() => request.abort(new DOMException("Time limit reached", "AbortError")), batchDeadline);
    let count = 0;
    try {
      for (const file of queued) {
        if (request.signal.aborted) break;
        setJob({count, file});
        let record;
        try {
          const query = new URLSearchParams({file, include_provenance: "1"});
          const graph = await api(`/api/dependencies/${encodeURIComponent(id)}?${query}`, {signal: request.signal});
          record = {file, compiled_file: graph.compiled_file ?? file, scopes: Object.keys(graph.intra_scopes),
            provenance: graph.provenance};
        } catch (error) {
          if (request.signal.aborted) break;
          record = {file, error: error.message};
        }
        if (controller.current !== request) return;
        count += 1;
        setRecords(previous => [...previous, record]);
      }
    } finally {
      clearTimeout(timeout);
      if (controller.current === request) {
        controller.current = null;
        setJob(null);
        setNotice(`${count} of ${queued.length} files processed${request.signal.aborted ? ` · ${request.signal.reason.message}` : ""}.`);
      }
    }
  };

  if (!files.length) return null;
  return <Disclosure title="Local corpus index" id="local-corpus-index">
    <div className="pf-v6-l-stack pf-m-gutter">
      <Search label="Filter files to index" value={fileQuery} disabled={Boolean(job)} onChange={setFileQuery}/>
      <p>{pending.length} of {matching.length} matching files left to index. Each batch processes up to {batchSize} files.</p>
      <div className="pf-v6-l-flex pf-m-gap-sm">
        <Button variant="primary" disabled={Boolean(job) || !queued.length} onClick={run}>Index next {queued.length} {queued.length === 1 ? "file" : "files"}</Button>
        {job && <Button onClick={() => controller.current?.abort(new DOMException("Cancelled", "AbortError"))}>Cancel indexing</Button>}
        <Button disabled={!records.length || Boolean(job)} onClick={() => downloadIndex(id, records)}>Download index JSON</Button>
      </div>
      <p role="status">{job ? `Processed ${job.count} files. Reading ${job.file}…` : notice}</p>
      {records.length > 0 && <>
        <Search label="Search indexed files and scopes" value={indexQuery} onChange={setIndexQuery}/>
        <p>{results.length} of {records.length} indexed files displayed.</p>
        <ul className="pf-v6-c-list">
          {results.map(record => <li key={record.file}>
              <Disclosure title={`${record.file} · ${record.error ? "Indexing failed"
                : `${record.scopes.length} ${record.scopes.length === 1 ? "scope" : "scopes"}`}`}>
              {record.error ? <p>{record.error}</p> : <>
                {record.file !== record.compiled_file && <p>Compiled through {record.compiled_file}</p>}
                <ul className="pf-v6-c-list">
                  {record.scopes.map(scope => <li key={scope}>
                    <Button variant="link" onClick={() => onGraph(record.file, scope)}>{scope}</Button>
                  </li>)}
                </ul>
              </>}
            </Disclosure>
          </li>)}
        </ul>
      </>}
    </div>
  </Disclosure>;
}
