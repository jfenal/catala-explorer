import {useEffect, useId, useLayoutEffect, useMemo, useRef, useState} from "react";
import {changed, edgeState, focused} from "./graph.js";
import {ComputationTooltip} from "./graph-tooltip.jsx";
import {Button, NativeSelect, Traversal} from "./ui.jsx";

const kinds = {input: "Input", scope: "Computation", gate: "Gate", external: "External",
  output: "Output", dependency: "Dependency"};
const portKinds = new Set(["input", "scope", "gate", "output"]);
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

function curvedLink(source, target) {
  const sx = source.x + source.width / 2;
  const sy = source.y + source.height / 2;
  const tx = target.x + target.width / 2;
  const ty = target.y + target.height / 2;
  const dx = tx - sx;
  const dy = ty - sy;
  const horizontal = Math.abs(dx) * (source.height + target.height)
    >= Math.abs(dy) * (source.width + target.width);
  const sign = (horizontal ? dx : dy) >= 0 ? 1 : -1;
  const ax = horizontal ? sx + sign * source.width / 2 : sx;
  const ay = horizontal ? sy : sy + sign * source.height / 2;
  const bx = horizontal ? tx - sign * (target.width / 2 + 4) : tx;
  const by = horizontal ? ty : ty - sign * (target.height / 2 + 4);
  const reach = 0.45 * Math.max(12, Math.abs(horizontal ? bx - ax : by - ay));
  const cx = horizontal ? sign * reach : 0;
  const cy = horizontal ? 0 : sign * reach;
  return {
    path: `M${ax} ${ay} C${ax + cx} ${ay + cy} ${bx - cx} ${by - cy} ${bx} ${by}`,
    from: [ax, ay],
    to: [bx + (horizontal ? sign * 4 : 0), by + (horizontal ? 0 : sign * 4)],
  };
}

function withinCanvas(node, x, y, {width, height}) {
  return {
    x: Math.max(4, Math.min(x, width - node.width - 4)),
    y: Math.max(4, Math.min(y, height - node.height - 4)),
  };
}

const arrowMoves = {ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12]};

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
  const links = graph.edges.map(edge => {
    const source = positions.get(edge.source);
    const target = positions.get(edge.target);
    const ax = source.x + source.width;
    const ay = source.y + source.height / 2;
    const bx = target.x - 4;
    const by = target.y + target.height / 2;
    const ports = {from: [ax, ay], to: [target.x, by]};
    if (!routed(source, target)) {
      const mid = (ax + bx) / 2;
      return {...ports, path: `M${ax} ${ay} C${mid} ${ay} ${mid} ${by} ${bx} ${by}`};
    }
    const rail = bottom + 8 + lane++ * 11;
    const departure = source.x + widthLimit + 10;
    const arrival = bx - 10;
    const radius = 8;
    const path = [
      `M${ax} ${ay} H${departure - radius}`,
      `Q${departure} ${ay} ${departure} ${ay + radius} V${rail - radius}`,
      `Q${departure} ${rail} ${departure + radius} ${rail} H${arrival - radius}`,
      `Q${arrival} ${rail} ${arrival} ${rail - radius} V${by + radius}`,
      `Q${arrival} ${by} ${arrival + radius} ${by} H${bx}`,
    ].join(" ");
    return {...ports, path};
  });
  return {width, height: bottom + lane * 11 + 23, widthLimit, positions, links};
}

export function Graph({
  graph, label, viewportId, canvasId, selected, direction, current, baseline, summary, onSelect, onDirectionChange,
  layoutKey, computationSource, inputRecords, onNodeActivate, roomy = false,
}) {
  const marker = useId();
  const regionId = viewportId ?? `${marker}-viewport`;
  const instructionsId = `${marker}-arrange-instructions`;
  const tooltipId = `${marker}-computation`;
  const viewport = useRef(null);
  const canvas = useRef(null);
  const drag = useRef(null);
  const ignoreClick = useRef(false);
  const hideTimer = useRef(null);
  const [hovered, setHovered] = useState(null);
  const [keyboardFocus, setKeyboardFocus] = useState(null);
  const tooltip = hovered ?? keyboardFocus;
  const tooltipNode = tooltip && graph.nodes.find(node => node.id === tooltip.id);
  const closeHover = () => {
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setHovered(null), 150);
  };
  useEffect(() => () => clearTimeout(hideTimer.current), []);
  useEffect(() => {
    if (!tooltipNode) return;
    const escape = event => {
      if (event.key === "Escape") {
        setHovered(null);
        setKeyboardFocus(null);
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [tooltipNode]);
  const [arranging, setArranging] = useState(false);
  const [offsets, setOffsets] = useState(() => new Map());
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
  const graphKey = useMemo(() => layoutKey ?? JSON.stringify([
    label, graph.nodes.map(({id, title}) => [id, title]),
    graph.edges.map(({source, target}) => [source, target]),
  ]), [layoutKey, label, graph.nodes, graph.edges]);
  useLayoutEffect(() => {
    drag.current = null;
    ignoreClick.current = false;
    setOffsets(previous => previous.size ? new Map() : previous);
  }, [graphKey]);
  const positions = new Map(layout.positions);
  for (const [id, offset] of offsets) {
    const node = layout.positions.get(id);
    if (node) positions.set(id, {...node, ...withinCanvas(node, node.x + offset.x, node.y + offset.y, layout)});
  }
  const move = (id, x, y) => {
    const node = layout.positions.get(id);
    const next = withinCanvas(node, x, y, layout);
    setOffsets(previous => {
      const positions = new Map(previous);
      if (next.x === node.x && next.y === node.y) positions.delete(id);
      else positions.set(id, {x: next.x - node.x, y: next.y - node.y});
      return positions;
    });
  };
  const point = event => new DOMPoint(event.clientX, event.clientY).matrixTransform(canvas.current.getScreenCTM().inverse());
  const startDrag = (event, id) => {
    if (event.button !== 0 || !event.isPrimary || (!arranging && event.pointerType !== "mouse")) return;
    ignoreClick.current = false;
    drag.current = {id, pointerId: event.pointerId, start: point(event), origin: positions.get(id),
      clientX: event.clientX, clientY: event.clientY, moved: false};
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveDrag = event => {
    const gesture = drag.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (!gesture.moved) {
      if (Math.hypot(event.clientX - gesture.clientX, event.clientY - gesture.clientY) < 4) return;
      gesture.moved = true;
      setHovered(null);
      setKeyboardFocus(null);
    }
    const cursor = point(event);
    move(gesture.id, gesture.origin.x + cursor.x - gesture.start.x, gesture.origin.y + cursor.y - gesture.start.y);
  };
  const finishDrag = event => {
    if (drag.current?.pointerId !== event.pointerId) return;
    ignoreClick.current = event.type === "pointerup" && drag.current.moved;
    drag.current = null;
  };
  const visible = selected == null ? null : focused(graph.edges, selected, direction);
  const nodeKinds = new Map(graph.nodes.map(node => [node.id, node.kind]));
  const ports = new Map();
  const links = graph.edges.map((edge, index) => {
    const link = offsets.has(edge.source) || offsets.has(edge.target)
      ? curvedLink(positions.get(edge.source), positions.get(edge.target)) : layout.links[index];
    for (const [id, [x, y]] of [[edge.source, link.from], [edge.target, link.to]]) {
      const kind = nodeKinds.get(id);
      if (portKinds.has(kind)) ports.set(JSON.stringify([id, x, y]), {id, x, y, kind});
    }
    return link;
  });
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
      <Button className={zoomButtonClass} aria-controls={regionId} aria-pressed={arranging}
        aria-describedby={arranging ? instructionsId : undefined}
        title="Enable touch and arrow-key arrangement"
        onClick={() => setArranging(value => !value)}>Arrange</Button>
      {arranging &&
        <span id={instructionsId} className="pf-v6-u-screen-reader">Drag with touch or move a focused node with the arrow keys.</span>}
      {(arranging || offsets.size > 0) &&
        <Button className={zoomButtonClass} aria-controls={regionId} disabled={!offsets.size}
          onClick={() => setOffsets(new Map())}>Reset layout</Button>}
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
      <svg ref={canvas} className="graph-canvas pf-v6-u-display-block pf-v6-u-mx-auto" data-arranging={arranging || undefined}
        id={canvasId} width={scaledWidth} height={scaledHeight}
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
          return <path className="connector" key={index} d={links[index].path} fill="none" strokeLinejoin="round"
            stroke={colors[color]} markerEnd={`url(#${marker}-${color})`} strokeWidth={delta ? 2.6 : 1.5}
            opacity={visible && !visible.links.has(edge) ? .37 : 1}
            strokeDasharray={mode === "inactive" ? "5 5" : mode === "unknown" ? "2 4" : undefined}
            data-source={edge.source} data-target={edge.target} data-state={mode}><title>{edge.label}</title></path>;
        })}</g>
        {graph.nodes.map(node => {
          const {x, y, height} = positions.get(node.id);
          const item = current?.nodes[node.id];
          const diff = changed(baseline?.nodes[node.id], item);
          const dim = visible && !visible.nodes.has(node.id);
          const description = item ? summary(node, item) : graph.static ? "" : "Awaiting run";
          const status = item?.status;
          const color = status === "open" ? "green" : status === "closed" ? "orange" : "grey";
          const canExplain = computationSource && (node.kind === "scope" || node.kind === "gate");
          const record = inputRecords?.get(node.field);
          const recordLabel = record && `${record.payloadTag ? "Optional record" : "Record"} · ${record.fields} ${record.fields === 1 ? "field" : "fields"}`;
          return <foreignObject key={node.id} x={x} y={y} width={layout.widthLimit} height={height} opacity={dim ? .53 : 1}>
            <button type="button" className={`node pf-v6-c-button pf-m-control pf-m-small${node.id === selected ? " pf-m-clicked" : ""}
              pf-v6-u-p-xs pf-v6-u-font-size-sm pf-v6-u-text-wrap pf-v6-u-text-break-word pf-v6-u-text-align-start${dim ? " dim" : ""}${diff ? " changed" : ""}`}
              title={canExplain ? undefined : node.title} data-id={node.id} data-kind={node.kind} data-status={status ?? "pending"}
              aria-description={[kinds[node.kind], recordLabel].filter(Boolean).join(". ")} aria-pressed={node.id === selected}
              aria-describedby={canExplain && tooltipNode?.id === node.id ? tooltipId : undefined}
              aria-label={[node.title, description, diff ? "Changed from baseline" : ""].filter(Boolean).join(". ")}
              onPointerEnter={canExplain ? event => {
                if (event.pointerType === "touch" || drag.current) return;
                clearTimeout(hideTimer.current);
                setHovered({id: node.id, element: event.currentTarget});
              } : undefined}
              onPointerLeave={canExplain ? closeHover : undefined}
              onFocus={canExplain ? event => {
                if (!event.currentTarget.matches(":focus-visible")) return;
                clearTimeout(hideTimer.current);
                setHovered(null);
                setKeyboardFocus({id: node.id, element: event.currentTarget});
              } : undefined}
              onBlur={canExplain ? () => setKeyboardFocus(null) : undefined}
              onPointerDown={event => startDrag(event, node.id)} onPointerMove={moveDrag}
              onPointerUp={finishDrag} onPointerCancel={finishDrag} onLostPointerCapture={finishDrag}
              onKeyDown={event => {
                const delta = arranging && arrowMoves[event.key];
                if (!delta) return;
                event.preventDefault();
                move(node.id, x + delta[0], y + delta[1]);
              }}
              onClick={event => {
                if (!ignoreClick.current || event.detail === 0) {
                  onSelect(node.id);
                  onNodeActivate?.(node);
                }
                ignoreClick.current = false;
              }}>
              <span className="pf-v6-l-stack pf-v6-u-min-width">
                <small className="graph-node-role">{kinds[node.kind]}</small><strong>{node.title}</strong>
                {recordLabel && <small>{recordLabel}</small>}
                {description && <span className={`pf-v6-c-label pf-m-${color} pf-m-compact pf-v6-u-text-wrap`}>
                  <span className="pf-v6-c-label__content">{diff && <span aria-hidden="true">◆ </span>}
                    <span className="graph-node-value">{description}</span>
                  </span>
                </span>}
              </span>
            </button>
          </foreignObject>;
        })}
        <g aria-hidden="true" pointerEvents="none">{[...ports].map(([key, {id, x, y, kind}]) =>
          <circle key={key} className="graph-port" data-node={id} data-kind={kind} cx={x} cy={y} r={2.5}
            opacity={visible && !visible.nodes.has(id) ? .53 : 1}/>)}</g>
      </svg>
    </div>
    {tooltipNode && <ComputationTooltip key={tooltipNode.id} id={tooltipId} node={tooltipNode} anchor={tooltip.element}
      {...computationSource} observed={current?.nodes[tooltipNode.id]?.source}
      onEnter={() => clearTimeout(hideTimer.current)} onLeave={closeHover}/>}
  </div>;
}
