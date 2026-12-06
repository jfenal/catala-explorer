import {changed, walk} from "./graph.js";

export function readRoute(search) {
  const params = new URLSearchParams(search);
  const space = params.get("space");
  const scope = params.get("scope");
  const guided = params.get("kind") === "guided" || params.get("view") === "guided";
  const browse = params.get("view") === "browse" || Boolean(space && !scope && !guided);
  return {
    corpus: params.get("corpus"),
    browse,
    browseSpaces: browse && (params.get("browse") === "spaces" || Boolean(space)),
    space,
    file: params.get("file"),
    scope,
    example: params.get("case"),
    guided,
    tab: params.get("tab") === "structure" ? "structure" : "run",
    baseline: params.get("baseline"),
    outputs: params.getAll("output"),
    tools: ["inputs", "structure", "path", "trace", "compare", "experiments"].find(tool => tool === params.get("tools")),
    layer: ["dependencies", "order", "calls", "end", "analysis"].find(layer => layer === params.get("layer")),
  };
}

export function workspaceUrl(route) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({
    corpus: route.corpus, view: route.browse ? "browse" : null, file: route.file, scope: route.scope, case: route.example,
    browse: route.browse && route.browseSpaces ? "spaces" : null, space: route.space,
    kind: route.guided ? "guided" : null, tab: route.tab === "structure" ? "structure" : null,
    baseline: route.baseline, layer: route.layer, tools: route.tools,
  })) if (value) params.set(key, value);
  for (const output of new Set(route.outputs ?? [])) params.append("output", output);
  return params.size ? "/?" + params : "/";
}

export function draftKey(route) {
  return JSON.stringify([route.corpus, route.file, route.scope, route.example, Boolean(route.guided)]);
}

export function stored(key, fallback) {
  try {
    return JSON.parse(sessionStorage.getItem("catala-workspace:" + key)) ?? fallback;
  } catch {
    return fallback;
  }
}

export function store(key, value) {
  try {
    sessionStorage.setItem("catala-workspace:" + key, JSON.stringify(value));
  } catch {
    // State remains usable in memory if tab storage is unavailable or full.
  }
}

export function changedPath(demo, baseline, current, output) {
  const upstream = walk(demo.edges, output, "backward");
  const differences = demo.nodes.filter(node => upstream.nodes.has(node.id)
    && changed(baseline?.nodes[node.id], current?.nodes[node.id]));
  const nodes = new Set([output]);
  for (const node of differences) {
    for (const id of walk(demo.edges, node.id, "forward").nodes) {
      if (upstream.nodes.has(id)) nodes.add(id);
    }
  }
  const first = differences.filter(node => node.kind !== "input")
    .sort((left, right) => left.column - right.column || left.row - right.row)[0];
  return {graph: {...demo, nodes: demo.nodes.filter(node => nodes.has(node.id)),
    edges: demo.edges.filter(edge => nodes.has(edge.source) && nodes.has(edge.target))},
  selected: first?.id ?? output};
}
