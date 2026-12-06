import assert from "node:assert/strict";
import test from "node:test";
import {
  alignCalls, caseInputChanges, comparisonExport, diffFields, handoffsFor, submittedCaseInputs, upstreamInputs,
} from "../web/replay-comparison.mjs";

function call(scope, binding, inputs, outputs, children = []) {
  return {scope, binding, inputs, outputs, children, source: {file: "rules.catala_en", line: 12}};
}

function pipeline(age, fee) {
  return call("Pipeline", null, {age, charge: fee}, {payable: fee}, [
    call("Review", "first", {age, charge: fee}, {fee}),
    call("Review", "final", {outstanding: fee}, {approved: true}),
  ]);
}

test("structural changes distinguish omitted, null, false and zero", () => {
  const before = {review: [{eligible: false, fee: 0}], old: null};
  const after = {review: [{eligible: true, fee: 0}], added: null};
  assert.deepEqual(diffFields(before, after), [
    {path: ["review", 0, "eligible"], baseline: false, current: true},
    {path: ["old"], baseline: null, current: undefined},
    {path: ["added"], baseline: undefined, current: null},
  ]);
  assert.deepEqual(diffFields({one: 1, two: 2}, {two: 2, one: 1}), []);
});

test("saved case inputs retain only edits against the shared starting facts", () => {
  const starting = {deal: {approved: true, fee: 0, optional: null}, rows: [{price: "2.00"}, {price: "3.00"}]};
  const first = {deal: {approved: false, fee: 0}, rows: [{price: "2.00"}, {price: "5.00"}]};
  const second = {deal: {...starting.deal}, rows: []};
  const firstEdits = caseInputChanges(starting, first);
  const secondEdits = caseInputChanges(starting, second);
  assert.deepEqual(firstEdits, [
    {path: ["deal", "approved"], value: false},
    {path: ["deal", "optional"], value: undefined},
    {path: ["rows", 1, "price"], value: "5.00"},
  ]);
  assert.deepEqual(secondEdits, [{path: ["rows"], value: []}]);
  assert.deepEqual(submittedCaseInputs(starting, firstEdits), first);
  assert.deepEqual(submittedCaseInputs(starting, secondEdits), second);
  assert.equal(starting.rows[1].price, "3.00");
});

test("aligns two calls to the same scope by binding despite reordered siblings", () => {
  const baseline = pipeline("20", "25.00");
  const current = pipeline("17", "30.00");
  current.children.reverse();
  current.children.splice(1, 0, call("Extra", "optional", {}, {}));
  const rows = alignCalls(baseline, current);
  assert.deepEqual(rows.map(row => [row.current?.binding, row.baseline?.binding, row.depth]), [
    [null, null, 0], ["final", "final", 1], ["optional", undefined, 1], ["first", "first", 1],
  ]);
  assert.deepEqual(rows.find(row => row.current?.binding === "first").current.inputs, {
    age: "17", charge: "30.00",
  });
});

test("matches handoffs in execution order and finds editable inputs backward", () => {
  const observed = pipeline("20", "25.00");
  const graph = {nodes: [{id: "a", title: "first"}, {id: "b", title: "final"}],
    edges: [{source: "a", target: "b"}]};
  const rows = alignCalls(null, observed);
  const transfers = handoffsFor(rows, graph);
  assert.equal(transfers.length, 1);
  const [handoff] = transfers;
  assert.equal(handoff.from.binding, "first");
  assert.deepEqual(handoff.from.path, ["fee"]);
  assert.equal(handoff.to.binding, "final");
  assert.deepEqual(handoff.to.path, ["outstanding"]);
  assert.equal(handoff.compilerEdge, true);
  assert.deepEqual(upstreamInputs(handoff.from.callId, rows, transfers, {age: 20, charge: 25}), [
    ["age"], ["charge"],
  ]);
  observed.children.reverse();
  assert.deepEqual(handoffsFor(alignCalls(null, observed), graph), []);
});

test("local comparison export keeps observed runs and records available provenance", () => {
  const current = {facts: {age: 20}, calls: pipeline("20", "25.00"), nodes: {},
    provenance: {compiler_version: "1.3.2", corpus_revision: "recorded"}};
  const payload = comparisonExport({demo: {scope: "Pipeline"}, current, baseline: null,
    route: "/api/scope/local?file=rules.catala_en&scope=Pipeline"}, {corpus: "local"});
  assert.equal(payload.scope, "Pipeline");
  assert.equal(payload.provenance.corpus, "local");
  assert.equal(payload.current.provenance.compiler_version, "1.3.2");
  assert.equal(payload.current.provenance.corpus_revision, "recorded");
  assert.deepEqual(payload.current.sources, [{file: "rules.catala_en", line: 12}]);
  assert.equal(payload.baseline, null);
});
