import assert from "node:assert/strict";
import test from "node:test";
import {
  changedScopes, discoverExperimentFields, encodeCandidate, evaluateCases, parseCaseFile, rangeValues, replaceFact, sameValue,
} from "../web/experiment-data.mjs";

const decimal = {oneOf: [{type: "number"}, {type: "string"}]};

test("nested option and list paths keep their exact transport type", () => {
  const specs = {type: "object", properties: {record: {type: "array", items: {oneOf: [
    {type: "null"}, {type: "object", properties: {Present: {$ref: "#/$defs/decimal"}}, required: ["Present"]},
  ]}}}, $defs: {decimal}};
  const facts = {record: [{Present: "9007199254740993.05"}, null]};
  const fields = discoverExperimentFields({input_schema: specs, fields: [{id: "record"}]}, facts);
  assert.deepEqual(fields.map(field => field.path), [["record", 0, "Present"]]);
  const values = rangeValues(fields[0], "9007199254740993.05", "9007199254740993.15", 3);
  assert.deepEqual(values, ["9007199254740993.05", "9007199254740993.1", "9007199254740993.15"]);
  assert.deepEqual(replaceFact(facts, fields[0].path, values[1]), {record: [{Present: values[1]}, null]});
  assert.equal(facts.record[0].Present, values[0]);
});

test("date sampling uses calendar days and keeps the selected bounds", () => {
  assert.deepEqual(rangeValues({kind: "date"}, "2024-02-28", "2024-03-01", 5), ["2024-02-28", "2024-02-29", "2024-03-01"]);
  assert.throws(() => rangeValues({kind: "date"}, "2024-02-30", "2024-03-01", 3));
});

test("the compiler's date-object transport stays intact", () => {
  const date = {oneOf: [
    {type: "string", description: "Accepts YYYY-MM-DD"},
    {type: "object", properties: {year: {type: "integer"}, month: {type: "integer"}, day: {type: "integer"}}},
  ]};
  const demo = {fields: [{id: "record"}], input_schema: {properties: {record: {properties: {date}}}}};
  const [field] = discoverExperimentFields(demo, {record: {date: {year: 2024, month: 2, day: 28}}});
  assert.equal(field.kind, "date");
  assert.equal(field.raw, "2024-02-28");
  assert.deepEqual(encodeCandidate(field, "2024-02-29"), {year: 2024, month: 2, day: 29});
});

test("case loading keeps the facts field valid in an ordinary input object", () => {
  const cases = parseCaseFile('[{"facts":false},{"label":"Try zero","facts":{"amount":"0"},"source":"sampled"}]');
  assert.deepEqual(cases.map(item => item.facts), [{facts: false}, {amount: "0"}]);
  assert.equal(cases[1].source, "sampled");
  const native = parseCaseFile('[{"facts":{"amount":1},"label":"A"}]', new Set(["facts", "label"]));
  assert.deepEqual(native[0].facts, {facts: {amount: 1}, label: "A"});
  assert.throws(() => parseCaseFile('[{"facts":{"amount":9007199254740993},"label":"A"}]'), /exact/);
});

test("scope comparisons keep repeated bindings distinct and ignore object key order", () => {
  const call = (binding, outputs) => ({scope: "Repeat", binding, outputs, children: []});
  const before = {...call(null, {}), children: [call("first", {a: 1, b: 2}), call("second", false)]};
  const after = {...before, children: [call("first", {b: 2, a: 1}), call("second", true)]};
  assert.deepEqual(changedScopes(before, after), ["Repeat / second · Repeat"]);
  assert.equal(sameValue(null, undefined), false);
});

test("evaluation keeps errors in place and stops after the first matching case", async () => {
  const ids = ["bad", "match", "later"];
  const seen = [];
  const results = await evaluateCases(ids.map(label => ({label})), async item => {
    seen.push(item.label);
    if (item.label === "bad") throw new Error("local diagnostic");
    return {match: true};
  }, {firstMatch: run => run.match, signal: new AbortController().signal});
  assert.deepEqual(seen, ["bad", "match"]);
  assert.deepEqual(results.map(item => item.error ?? item.run.match), ["local diagnostic", true]);
});
