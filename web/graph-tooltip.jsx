import {useEffect, useLayoutEffect, useRef, useState} from "react";
import {createPortal} from "react-dom";
import {api, exceptionsRoute} from "./api.js";

function definitions(trees) {
  return trees.flatMap(tree => [...tree.rules, ...definitions(tree.exceptions)]);
}

function definitionPreview(source) {
  if (!source?.text) return "";
  const start = source.line - source.first;
  const count = (source.end_line ?? source.line) - source.line + 1;
  const text = source.text.split("\n").slice(start, start + Math.min(count, 8)).join("\n").trim();
  return text && count > 8 ? text + "\n…" : text;
}

export function ComputationTooltip({id, anchor, node, corpus, file, scope, observed, onEnter, onLeave}) {
  const [result, setResult] = useState(null);
  const element = useRef(null);
  const url = file && scope ? exceptionsRoute(corpus, file, scope, node.title) : node.source
    ? `/api/source/${corpus}?${new URLSearchParams({file: node.source.file, line: node.source.line})}` : null;

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const data = url ? await api(url, {signal: controller.signal}) : null;
        if (!controller.signal.aborted) setResult({url, data});
      } catch {
        if (!controller.signal.aborted) setResult({url, data: null});
      }
    }, 180);
    return () => {clearTimeout(timer); controller.abort();};
  }, [url]);

  const ready = result?.url === url;
  useLayoutEffect(() => {
    if (!ready) return;
    const tip = element.current;
    const place = () => {
      const bounds = anchor.getBoundingClientRect();
      const {width, height} = tip.getBoundingClientRect();
      const below = bounds.bottom + 5;
      const y = below + height <= window.innerHeight - 8 ? below : bounds.top - height - 5;
      tip.style.left = `${Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8))}px`;
      tip.style.top = `${Math.max(8, y)}px`;
    };
    const observer = new ResizeObserver(place);
    observer.observe(tip);
    observer.observe(anchor);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    place();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, ready]);
  if (!ready) return null;

  const data = result.data;
  const rules = definitions(data?.trees ?? []);
  const matching = rules.find(({source}) => source && observed?.file === source.file
    && source.line <= observed.line && observed.line <= source.end_line);
  const rule = matching ?? rules.find(item => item.source);
  const source = rule?.source ?? observed ?? (data?.text ? data : null);
  const computation = definitionPreview(source);

  return createPortal(<div ref={element} id={id} className="graph-tooltip" role="tooltip"
    onPointerEnter={onEnter} onPointerLeave={onLeave}>
    {computation ? <pre>{computation}</pre> : <p>{node.detail || "No definition available."}</p>}
    {rules.length > 1 && <small>{matching ? "Observed rule" : "Rule preview"} · {rules.length} definitions. Select the node to see all rules.</small>}
  </div>, document.body);
}
