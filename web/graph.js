export function walk(edges, selected, direction) {
  const nodes = new Set([selected]);
  const visited = new Map([[selected, 0]]);
  const links = new Set();
  const backward = direction === "backward";
  const from = backward ? "target" : "source";
  const to = backward ? "source" : "target";
  const queue = [selected];
  for (const id of queue) {
    for (const edge of edges) {
      if (edge[from] !== id) continue;
      links.add(edge);
      if (nodes.has(edge[to])) continue;
      nodes.add(edge[to]);
      visited.set(edge[to], visited.get(id) + 1);
      queue.push(edge[to]);
    }
  }
  return {nodes, links, visited};
}

export function focused(edges, selected, direction) {
  if (direction !== "both") return walk(edges, selected, direction);
  const a = walk(edges, selected, "backward");
  const b = walk(edges, selected, "forward");
  return {nodes: new Set([...a.nodes, ...b.nodes]), links: new Set([...a.links, ...b.links])};
}

export const statuses = {
  open: "Open", closed: "Closed", inactive: "Inactive branch",
  not_evaluated: "Not evaluated", not_observed: "No trace value", not_applicable: "Not applicable",
  missing: "Missing facts", evaluated: "Evaluated",
};

export function changed(before, after) {
  if (!before || !after) return false;
  return before.status !== after.status || JSON.stringify(before.value) !== JSON.stringify(after.value);
}

export function edgeState(edge, run) {
  if (!edge.when) return "flow";
  const condition = run?.nodes[edge.when]?.status;
  if (condition === "open") return "active";
  if (["closed", "inactive", "not_applicable"].includes(condition)) return "inactive";
  return "unknown";
}

export function scopeFlow(graph, roots, localScopes, includeConsumers = false) {
  const edges = graph.edges.map(link => ({
    source: String(link.from), target: String(link.to), label: "Possible dependency",
  }));
  const rooted = Object.entries(graph.nodes).filter(([, name]) => roots.includes(name));
  const included = new Set(rooted.flatMap(([id]) => [...walk(edges, id, "backward").nodes]));
  if (includeConsumers) {
    for (const [id] of rooted) {
      for (const consumer of walk(edges, id, "forward").nodes) included.add(consumer);
    }
  }
  if (!included.size) {
    for (const id of Object.keys(graph.nodes)) included.add(id);
  }
  const visible = edges.filter(link => included.has(link.source) && included.has(link.target));
  const incoming = new Map([...included].map(id => [id, []]));
  for (const link of visible) incoming.get(link.target).push(link.source);
  const ranks = new Map();
  const nextRow = new Map();
  function rank(id) {
    if (!ranks.has(id)) {
      ranks.set(id, 0);
      ranks.set(id, Math.max(0, ...incoming.get(id).map(parent => rank(parent) + 1)));
    }
    return ranks.get(id);
  }
  const nodes = [...included].map(id => {
    const title = graph.nodes[id];
    const column = rank(id);
    const row = nextRow.get(column) ?? 0;
    nextRow.set(column, row + 1);
    return {id, title, column, row, kind: localScopes.includes(title) ? "scope" : "dependency"};
  });
  return {nodes, edges: visible, static: true};
}
