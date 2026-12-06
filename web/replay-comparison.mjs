function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function entries(value) {
  if (Array.isArray(value)) return value.map((item, index) => [index, item]);
  return record(value) ? Object.entries(value) : [];
}

function fingerprint(value) {
  if (Array.isArray(value)) return "[" + value.map(fingerprint).join(",") + "]";
  if (record(value)) return "{" + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ":" + fingerprint(value[key])).join(",") + "}";
  return JSON.stringify(value);
}

function compareFields(baseline, current, path, splitResizedLists) {
  if (Object.is(baseline, current)) return [];
  if (record(baseline) && record(current) || Array.isArray(baseline) && Array.isArray(current)
      && (splitResizedLists || baseline.length === current.length)) {
    const keys = new Set([...entries(baseline), ...entries(current)].map(([key]) => key));
    return [...keys].flatMap(key => compareFields(
      Object.hasOwn(baseline, key) ? baseline[key] : undefined,
      Object.hasOwn(current, key) ? current[key] : undefined,
      [...path, key], splitResizedLists,
    ));
  }
  return [{path, baseline, current}];
}

export function diffFields(baseline, current) {
  return compareFields(baseline, current, [], true);
}

export function caseInputChanges(reference, submitted) {
  return compareFields(reference, submitted, [], false).map(({path, current}) => ({path, value: current}));
}

export function submittedCaseInputs(reference, changes) {
  const facts = structuredClone(reference);
  for (const {path, value} of changes) {
    const parent = path.slice(0, -1).reduce((item, key) => item[key], facts);
    const key = path.at(-1);
    if (value === undefined) delete parent[key];
    else Object.defineProperty(parent, key, {value, enumerable: true, writable: true, configurable: true});
  }
  return facts;
}

export function displayPath(path) {
  return path.reduce((label, key) => typeof key === "number" ? label + "[" + key + "]"
    : label ? label + "." + key : key, "") || "Value";
}

function invocations(calls) {
  const counts = new Map();
  return new Map(calls.map((call, index) => {
    const name = call.binding ? ["binding", call.binding] : ["scope", call.scope];
    const identity = JSON.stringify(name);
    const occurrence = (counts.get(identity) ?? 0) + 1;
    counts.set(identity, occurrence);
    return [JSON.stringify([...name, occurrence]), {call, index, occurrence}];
  }));
}

export function alignCalls(baseline, current) {
  const rows = [];
  function align(left, right, path, parentId, depth) {
    const old = invocations(left);
    const next = invocations(right);
    for (const key of new Set([...next.keys(), ...old.keys()])) {
      const before = old.get(key);
      const after = next.get(key);
      const ids = [...path, key];
      const id = JSON.stringify(ids);
      rows.push({
        id, parentId, depth, occurrence: (after ?? before).occurrence,
        baseline: before?.call, current: after?.call,
        baselineIndex: before?.index, currentIndex: after?.index,
      });
      align(before?.call.children ?? [], after?.call.children ?? [], ids, id, depth + 1);
    }
  }
  align(baseline ? [baseline] : [], current ? [current] : [], [], null, 0);
  return rows;
}

function* fields(value, path = []) {
  for (const [key, nested] of entries(value)) {
    const next = [...path, key];
    yield [next, nested];
    yield* fields(nested, next);
  }
}

function edgePairs(demo) {
  const titles = new Map((demo.nodes ?? []).map(node => [node.id, node.title]));
  return new Set((demo.edges ?? []).map(edge => JSON.stringify([
    titles.get(edge.source), titles.get(edge.target),
  ])));
}

export function handoffsFor(rows, demo, side = "current") {
  const children = new Map();
  for (const row of rows.filter(row => row[side])) {
    const siblings = children.get(row.parentId) ?? [];
    siblings.push(row);
    children.set(row.parentId, siblings);
  }
  for (const siblings of children.values()) siblings.sort((a, b) => a[side + "Index"] - b[side + "Index"]);
  const graph = edgePairs(demo);
  const transfers = [];
  let sequence = 0;
  function level(parentId, depth) {
    const outputs = new Map();
    for (const row of children.get(parentId) ?? []) {
      const call = row[side];
      const matched = [];
      const order = ++sequence;
      for (const [path, value] of fields(call.inputs)) {
        if (matched.some(prefix => prefix.every((key, index) => path[index] === key))) continue;
        const seen = outputs.get(fingerprint(value)) ?? [];
        // Equal scalar values alone can coincide. A compiler edge can support a
        // candidate between direct bindings of the inspected replay scope.
        const candidates = seen.map(from => ({
          from,
          compilerEdge: depth === 1 && from.binding != null && call.binding != null
            && graph.has(JSON.stringify([from.binding, call.binding])),
        }));
        const supported = candidates.filter(item => item.compilerEdge);
        if (!candidates.length) continue;
        matched.push(path);
        for (const {from, compilerEdge} of supported.length ? supported : candidates.slice(-3)) {
          transfers.push({
            id: JSON.stringify([from.callId, from.path, row.id, path]), from, compilerEdge,
            to: {callId: row.id, binding: call.binding, scope: call.scope, source: call.source, path, value, order},
          });
        }
      }
      level(row.id, depth + 1);
      for (const [path, value] of fields(call.outputs)) {
        const key = fingerprint(value);
        const seen = outputs.get(key) ?? [];
        seen.push({callId: row.id, binding: call.binding, scope: call.scope, source: call.source, path, value, order});
        outputs.set(key, seen);
      }
    }
  }
  level(null, 0);
  return transfers;
}

export function upstreamInputs(start, rows, handoffs, facts) {
  const calls = new Map(rows.filter(row => row.current).map(row => [row.id, row.current]));
  const rootInputs = rows.find(row => row.current && row.parentId === null)?.current.inputs;
  const submitted = new Map([...fields(facts)].map(([path, value]) => [JSON.stringify(path), {path, value}]));
  // The trace can normalize a submitted number to text. Index the compiler's
  // observed root value for the same editable path when that value exists.
  for (const [path, value] of fields(rootInputs)) {
    const saved = submitted.get(JSON.stringify(path));
    if (saved) saved.value = value;
  }
  const indexed = new Map();
  const match = (key, value) => JSON.stringify([key, fingerprint(value)]);
  for (const {path, value} of submitted.values()) {
    const key = match(path.at(-1), value);
    const matches = indexed.get(key) ?? [];
    matches.push(path);
    indexed.set(key, matches);
  }
  const sources = new Map();
  for (const {from, to} of handoffs) {
    const matches = sources.get(to.callId) ?? new Set();
    matches.add(from.callId);
    sources.set(to.callId, matches);
  }
  const paths = new Map();
  const queue = new Set([start]);
  for (const callId of queue) {
    for (const [path, value] of fields(calls.get(callId)?.inputs)) {
      for (const candidate of indexed.get(match(path.at(-1), value)) ?? []) {
        paths.set(JSON.stringify(candidate), candidate);
      }
    }
    for (const producer of sources.get(callId) ?? []) queue.add(producer);
  }
  return [...paths.values()];
}

export function runOutputs(run, demo) {
  if (!run) return undefined;
  if (record(run.calls?.outputs) && Object.keys(run.calls.outputs).length) return run.calls.outputs;
  const outputs = demo.nodes?.filter(node => node.kind === "output" || node.id === demo.outcome) ?? [];
  return Object.fromEntries(outputs.filter(node => Object.hasOwn(run.nodes ?? {}, node.id))
    .map(node => [node.title, run.nodes[node.id].value]));
}

export function comparisonExport(active, provenance) {
  function packaged(run) {
    if (!run) return null;
    const sources = new Map();
    const stack = run.calls ? [run.calls] : [];
    for (const call of stack) {
      if (call.source) {
        const {file, line} = call.source;
        sources.set(JSON.stringify([file, line]), {file, line});
      }
      stack.push(...(call.children ?? []));
    }
    for (const node of Object.values(run.nodes ?? {})) {
      if (node.source) {
        const {file, line} = node.source;
        sources.set(JSON.stringify([file, line]), {file, line});
      }
    }
    return {
      facts: run.facts, outputs: runOutputs(run, active.demo), nodes: run.nodes, calls: run.calls,
      provenance: run.provenance ?? null, sources: [...sources.values()],
    };
  }
  return {
    format: "catala-explorer-replay-comparison", version: 1,
    scope: active.demo.scope ?? active.current?.calls?.scope ?? null,
    route: active.route, provenance: provenance ?? active.demo.provenance ?? null,
    baseline: packaged(active.baseline), current: packaged(active.current),
  };
}
