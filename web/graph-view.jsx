import {useId, useLayoutEffect, useMemo, useRef, useState} from "react";
import {changed, edgeState, focused} from "./graph.js";
import {Button, NativeSelect, Traversal} from "./ui.jsx";

const kinds = {input: "Input", scope: "Scope / computation", gate: "Gate", external: "External",
  output: "Outcome", dependency: "Dependency"};
const colors = {
  regular: "var(--pf-t--global--text--color--subtle)",
  live: "var(--pf-t--global--color--status--success--default)",
  muted: "var(--pf-t--global--border--color--control--default)",
  changed: "var(--pf-t--global--color--brand--default)",
  stopped: "var(--pf-t--global--color--status--warning--default)",
};
const padding = 22;
const top = 18;
const rowGap = 14;
const initialNodeHeight = 48;
const viewportHeights = [["auto", "Auto height"], ["33vh", "1/3 screen"], ["50vh", "1/2 screen"],
  ["66vh", "2/3 screen"], ["100vh", "Full height"], ["fit", "Fit height"]];
const zoomStep = 25;
const minimumZoom = 25;
const maximumZoom = 200;
const zoomButtonClass = "pf-v6-u-py-0 pf-v6-u-px-xs pf-v6-u-font-size-xs";

function routed(a, b) {
  return b.column - a.column > 2 || b.column - a.column === 2 && b.row === a.row;
}

function positionGraph(graph, available, nodeSizes) {
  const columns = Math.max(0, ...graph.nodes.map(node => node.column)) + 1;
  const rows = Math.max(0, ...graph.nodes.map(node => node.row)) + 1;
  const width = Math.max(available, columns * 145 + padding * 2);
  const slot = (width - 2 * padding) / columns;
  const widthLimit = Math.min(224, slot - padding);
  const rowHeights = Array(rows).fill(0);
  for (const {id, row} of graph.nodes) {
    rowHeights[row] = Math.max(rowHeights[row], nodeSizes.get(id)?.height ?? initialNodeHeight);
  }
  let bottom = top;
  const rowTops = rowHeights.map(height => {
    const y = bottom;
    bottom += height + rowGap;
    return y;
  });
  const positions = new Map(graph.nodes.map(node => {
    const size = nodeSizes.get(node.id);
    const height = size?.height ?? initialNodeHeight;
    return [node.id, {
      x: padding + slot * node.column + (slot - widthLimit) / 2,
      y: rowTops[node.row] + (rowHeights[node.row] - height) / 2,
      width: Math.min(widthLimit, size?.width ?? widthLimit), height,
      column: node.column, row: node.row,
    }];
  }));
  let lane = 0;
  const paths = graph.edges.map(edge => {
    const source = positions.get(edge.source);
    const target = positions.get(edge.target);
    const ax = source.x + source.width;
    const ay = source.y + source.height / 2;
    const bx = target.x - 4;
    const by = target.y + target.height / 2;
    if (!routed(source, target)) {
      const mid = (ax + bx) / 2;
      return `M${ax} ${ay} C${mid} ${ay} ${mid} ${by} ${bx} ${by}`;
    }
    const rail = bottom + 8 + lane++ * 11;
    const departure = source.x + widthLimit + 10;
    const arrival = bx - 10;
    const radius = 8;
    return [
      `M${ax} ${ay} H${departure - radius}`,
      `Q${departure} ${ay} ${departure} ${ay + radius} V${rail - radius}`,
      `Q${departure} ${rail} ${departure + radius} ${rail} H${arrival - radius}`,
      `Q${arrival} ${rail} ${arrival} ${rail - radius} V${by + radius}`,
      `Q${arrival} ${by} ${arrival + radius} ${by} H${bx}`,
    ].join(" ");
  });
  return {width, height: bottom + lane * 11 + 23, widthLimit, positions, paths};
}

export function Graph({
  graph, label, viewportId, canvasId, selected, direction, current, baseline, summary, onSelect, onDirectionChange, roomy = false,
}) {
  const marker = useId();
  const regionId = viewportId ?? `${marker}-viewport`;
  const viewport = useRef(null);
  const [height, setHeight] = useState("auto");
  const [zoom, setZoom] = useState(100);
  const [viewportSize, setViewportSize] = useState({width: 0, height: 0, maxHeight: Infinity});
  const [nodeSizes, setNodeSizes] = useState(() => new Map());
  const [windowHeight, setWindowHeight] = useState(() => window.innerHeight);
  const compact = !roomy && height === "auto";
  useLayoutEffect(() => {
    const element = viewport.current;
    const measure = () => {
      const {clientWidth: width, clientHeight: height} = element;
      const maxHeight = parseFloat(getComputedStyle(element).maxHeight) || Infinity;
      setViewportSize(previous => previous.width === width && previous.height === height && previous.maxHeight === maxHeight
        ? previous : {width, height, maxHeight});
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    const measureWindow = () => setWindowHeight(window.innerHeight);
    if (roomy) window.addEventListener("resize", measureWindow);
    return () => {
      observer.disconnect();
      if (roomy) window.removeEventListener("resize", measureWindow);
    };
  }, [compact, roomy]);
  useLayoutEffect(() => {
    const buttons = [...viewport.current.querySelectorAll("button[data-id]")];
    const measureNodes = () => {
      const sizes = new Map(buttons.map(button => [button.dataset.id, {
        width: button.offsetWidth, height: button.offsetHeight,
      }]));
      setNodeSizes(previous => previous.size === sizes.size && [...sizes].every(([id, size]) =>
        previous.get(id)?.width === size.width && previous.get(id)?.height === size.height) ? previous : sizes);
    };
    const observer = new ResizeObserver(measureNodes);
    for (const button of buttons) observer.observe(button, {box: "border-box"});
    measureNodes();
    return () => observer.disconnect();
  }, [graph.nodes]);
  const available = viewportSize.width;
  const layout = useMemo(() => positionGraph(graph, available, nodeSizes), [graph, available, nodeSizes]);
  const visible = selected == null ? null : focused(graph.edges, selected, direction);
  const autoLimit = roomy ? windowHeight * 2 / 3 : viewportSize.maxHeight;
  const heightLimit = height === "auto" ? autoLimit : height === "fit" ? Infinity : viewportSize.height || Infinity;
  const scale = zoom === "fit" ? Math.min(1, (available || layout.width) / layout.width, heightLimit / layout.height) : zoom / 100;
  const percentage = Math.max(1, Math.round(scale * 100));
  const changeZoom = amount => setZoom(Math.max(minimumZoom, Math.min(maximumZoom, percentage + amount)));
  const scaledWidth = Math.max(1, Math.floor(layout.width * scale));
  const scaledHeight = Math.max(1, Math.floor(layout.height * scale));
  const autoHeight = roomy && scaledHeight > autoLimit ? "66vh" : "";
  const fixedHeight = height === "auto" ? autoHeight : height === "fit" ? "" : height;
  const focus = id => {
    onSelect(id || null);
    if (!id) return;
    const region = viewport.current;
    const node = region.querySelector(`button[data-id="${CSS.escape(id)}"]`);
    if (!node) return;
    const bounds = region.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    if (box.left < bounds.left || box.right > bounds.right) region.scrollLeft += box.left - bounds.left - 16;
    if (box.top < bounds.top || box.bottom > bounds.bottom) region.scrollTop += box.top - bounds.top - 16;
  };
  const scrollClass = compact ? "pf-v6-c-panel__main" : "pf-v6-c-scroll-inner-wrapper pf-v6-u-display-block";
  return <div className={`pf-v6-c-panel pf-m-secondary${compact ? " pf-m-scrollable" : ""}`}>
    <div className="pf-v6-c-panel__header pf-v6-u-p-xs pf-v6-l-flex pf-m-align-items-center pf-m-gap-xs">
      <div className="pf-m-spacer-xs"><NativeSelect className="pf-v6-u-py-0 pf-v6-u-pl-sm pf-v6-u-font-size-xs" aria-label="Graph height"
        aria-controls={regionId} value={height} onChange={event => setHeight(event.target.value)}>
        {viewportHeights.map(([key, title]) => <option key={key} value={key}>{title}</option>)}
      </NativeSelect></div>
      <div className="pf-v6-l-flex pf-m-gap-xs" role="group" aria-label="Graph zoom">
        <Button className={zoomButtonClass} aria-label="Zoom out" aria-controls={regionId}
          disabled={percentage <= minimumZoom} onClick={() => changeZoom(-zoomStep)}>−</Button>
        <Button className={zoomButtonClass} aria-label={`Reset zoom, currently ${percentage}%`} aria-controls={regionId}
          onClick={() => setZoom(100)}>{percentage}%</Button>
        <Button className={zoomButtonClass} aria-label="Zoom in" aria-controls={regionId}
          disabled={percentage >= maximumZoom} onClick={() => changeZoom(zoomStep)}>+</Button>
        <Button className={zoomButtonClass} aria-controls={regionId} aria-pressed={zoom === "fit"} onClick={() => setZoom("fit")}>Fit</Button>
      </div>
    </div>
    {onDirectionChange && <div className="pf-v6-c-panel__header pf-v6-u-p-xs pf-v6-l-flex pf-m-align-items-center pf-m-gap-xs">
      <NativeSelect compact aria-label="Focus node" aria-controls={regionId} value={selected ?? ""}
        onChange={event => focus(event.target.value)}>
        <option value="">All nodes</option>
        {graph.nodes.map(node => <option key={node.id} value={node.id}>{node.title}</option>)}
      </NativeSelect>
      <Traversal label="Traversal direction" value={direction} onChange={onDirectionChange} arrows/>
    </div>}
    <div ref={viewport} id={regionId} className={`${scrollClass}${fixedHeight ? ` pf-v6-u-h-${fixedHeight}` : ""}`}
      role="region" aria-label={label} tabIndex={0}>
      <svg className="pf-v6-u-display-block pf-v6-u-mx-auto" id={canvasId} width={scaledWidth} height={scaledHeight}
        viewBox={`0 0 ${layout.width} ${layout.height}`}>
        <defs>{Object.entries(colors).map(([key, color]) => <marker key={key}
          id={`${marker}-${key}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0 0 L8 4 L0 8 L2 4 Z" fill={color}/>
        </marker>)}</defs>
        <g aria-hidden="true">{graph.edges.map((edge, index) => {
          const mode = edgeState(edge, current);
          const delta = baseline && current && mode !== edgeState(edge, baseline);
          const color = mode === "flow" ? "regular" : mode === "active" ? delta ? "changed" : "live"
            : mode === "inactive" && delta ? "stopped" : "muted";
          return <path className="connector" key={index} d={layout.paths[index]} fill="none" strokeLinejoin="round"
            stroke={colors[color]} markerEnd={`url(#${marker}-${color})`} strokeWidth={delta ? 2.6 : 1.5}
            opacity={visible && !visible.links.has(edge) ? .37 : 1}
            strokeDasharray={mode === "inactive" ? "5 5" : mode === "unknown" ? "2 4" : undefined}
            data-source={edge.source} data-target={edge.target} data-state={mode}><title>{edge.label}</title></path>;
        })}</g>
        {graph.nodes.map(node => {
          const {x, y, height} = layout.positions.get(node.id);
          const item = current?.nodes[node.id];
          const diff = changed(baseline?.nodes[node.id], item);
          const dim = visible && !visible.nodes.has(node.id);
          const description = item ? summary(node, item) : graph.static ? "" : "Awaiting run";
          const status = item?.status;
          const color = status === "open" ? "green" : status === "closed" ? "orange" : "grey";
          return <foreignObject key={node.id} x={x} y={y} width={layout.widthLimit} height={height} opacity={dim ? .53 : 1}>
            <button type="button" className={`node pf-v6-c-button pf-m-control pf-m-small${node.id === selected ? " pf-m-clicked" : ""}
              pf-v6-u-p-xs pf-v6-u-font-size-sm pf-v6-u-text-wrap pf-v6-u-text-break-word pf-v6-u-text-align-start${dim ? " dim" : ""}${diff ? " changed" : ""}`}
              title={node.title} data-id={node.id} data-kind={node.kind} data-status={status ?? "pending"}
              aria-pressed={node.id === selected} aria-label={[node.title, description, diff ? "Changed from baseline" : ""].filter(Boolean).join(". ")}
              onClick={() => onSelect(node.id)}>
              <span className="pf-v6-l-stack pf-v6-u-min-width">
                <small>{kinds[node.kind]}</small><strong>{node.title}</strong>
                {description && <span className={`pf-v6-c-label pf-m-${color} pf-m-compact pf-v6-u-text-wrap`}>
                  <span className="pf-v6-c-label__content">{diff && <span aria-hidden="true">◆ </span>}<span>{description}</span></span>
                </span>}
              </span>
            </button>
          </foreignObject>;
        })}
      </svg>
    </div>
  </div>;
}
