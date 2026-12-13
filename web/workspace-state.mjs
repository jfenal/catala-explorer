import {changed, walk} from "./graph.js";

export function readRoute(search) {
  const params = new URLSearchParams(search);
  const view = params.get("view");
  const space = params.get("space");
  const requestedScope = params.get("scope");
  const legacyTools = params.get("tools");
  const legacyLayer = params.get("layer");
  const graph = ["types", "scopes", "end"].find(key => key === params.get("graph") || "@" + key === requestedScope)
    ?? (requestedScope === "@end-to-end" || legacyLayer === "end" ? "end" : undefined);
  const scope = graph && requestedScope?.startsWith("@") ? null : requestedScope;
  const guided = params.get("kind") === "guided" || view === "guided" && !scope && !params.get("file");
  const analysis = view === "corpus" || Boolean(graph) || legacyTools === "structure" && legacyLayer === "analysis";
  const workflow = view === "workflow" || legacyTools === "structure" && legacyLayer === "order" && Boolean(space);
  const browse = workflow || view === "browse" || Boolean(!analysis && space && !scope && !guided);
  const calls = legacyTools === "structure" && legacyLayer === "calls";
  const structure = !calls && (params.get("tab") === "structure" || view === "compiler" || legacyTools === "structure");
  return {
    corpus: params.get("corpus"),
    browse,
    browseSpaces: browse && (workflow || params.get("browse") === "spaces" || Boolean(space)),
    analysis,
    graph,
    space,
    stage: params.get("stage"),
    file: params.get("file"),
    scope,
    example: params.get("case") ?? params.get("example"),
    filter: params.get("filter"),
    guided,
    tab: structure ? "structure" : "run",
    baseline: params.get("baseline"),
    outputs: params.getAll("output"),
    graphOutput: params.get("graph-output"),
    tools: calls ? "calls" : ["inputs", "path", "trace", "calls", "compare", "experiments"].find(tool => tool === legacyTools),
  };
}

export function workspaceUrl(route) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({
    corpus: route.corpus,
    view: route.analysis ? "corpus" : route.browse ? (route.browseSpaces ? "workflow" : "browse")
      : route.guided || route.file && route.scope ? "scope" : null,
    file: route.file, scope: route.scope, case: route.example, space: route.space, stage: route.stage,
    kind: route.guided ? "guided" : null, tab: route.tab, graph: route.graph, filter: route.filter,
    baseline: route.baseline, tools: route.tools, "graph-output": route.graphOutput,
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

export function outputPath(demo, output) {
  const {nodes} = walk(demo.edges, output, "backward");
  return {...demo, nodes: demo.nodes.filter(node => nodes.has(node.id)),
    edges: demo.edges.filter(edge => nodes.has(edge.source) && nodes.has(edge.target))};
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
