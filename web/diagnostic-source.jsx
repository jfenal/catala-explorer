import {useState} from "react";
import {api} from "./api.js";
import {Code, Disclosure} from "./ui.jsx";

function SourceLocation({corpus, file, line}) {
  const [result, setResult] = useState(null);
  return <Disclosure title={`Source at ${file}:${line}`} onToggle={event => {
    if (!event.currentTarget.open || result) return;
    setResult({loading: true});
    api(`/api/source/${corpus}?${new URLSearchParams({file, line})}`)
      .then(excerpt => setResult({excerpt}), error => setResult({error: error.message}));
  }}>
    {result?.loading && <p>Loading source…</p>}
    {result?.error && <p>{result.error}</p>}
    {result?.excerpt && <>
      {result.excerpt.heading && <p>{result.excerpt.heading}</p>}
      <Code>{result.excerpt.text.split("\n").map((text, index) => {
        const number = result.excerpt.first + index;
        const row = `${number}  ${text}\n`;
        return number === result.excerpt.line ? <mark key={number}>{row}</mark> : row;
      })}</Code>
    </>}
  </Disclosure>;
}

export function DiagnosticSource({corpus, message}) {
  const locations = new Map();
  for (const match of message.matchAll(/([\p{L}\p{N}_./ -]+\.catala_[a-z]{2}(?:\.md)?):(\d+)/giu)) {
    const file = match[1].trim();
    const line = match[2];
    locations.set(`${file}:${line}`, {file, line});
  }
  return [...locations].map(([key, location]) => <SourceLocation key={key} corpus={corpus} {...location}/>);
}
