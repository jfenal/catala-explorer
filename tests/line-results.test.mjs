import assert from "node:assert/strict";
import test from "node:test";
import {matchLineResults} from "../web/line-results.mjs";

test("discovers a nested recorded list and aligns results by exact shared key", () => {
  const rows = [{reference: 4, amount: 10}, {reference: 0, amount: 10}];
  const output = {ledger: {checked: [{reference: 0, approved: false}, {reference: 4, approved: true}]}};
  assert.deepEqual(matchLineResults(rows, output), {
    field: "reference",
    outputPath: ["ledger", "checked"],
    results: [{reference: 4, approved: true}, {reference: 0, approved: false}],
  });
});

test("rejects duplicates, mismatched key types, incomplete and extra records", () => {
  const rows = [{reference: 0}, {reference: 1}];
  for (const output of [
    [{reference: "0", result: true}, {reference: "1", result: false}],
    [{reference: 0, result: true}, {reference: 0, result: false}],
    [{reference: 0, result: true}],
    [{reference: 0}, {reference: 1}, {reference: 2}],
    [{reference: 0}, null],
  ]) assert.equal(matchLineResults(rows, output), null);
  assert.equal(matchLineResults([], []), null);
});

test("rejects different possible assignments and competing output paths", () => {
  const rows = [{id: "a", code: 1}, {id: "b", code: 2}];
  assert.equal(matchLineResults(rows, [{id: "a", code: 2}, {id: "b", code: 1}]), null);
  const output = [{id: "b", result: "done"}, {id: "a", result: "pending"}];
  assert.equal(matchLineResults(rows, {one: output, two: output}), null);
});

test("accepts multiple keys when they give the same assignment", () => {
  const rows = [{id: "a", code: 1}, {id: "b", code: 2}];
  const output = [{id: "b", code: 2, result: "done"}, {id: "a", code: 1, result: "pending"}];
  assert.deepEqual(matchLineResults(rows, output), {
    field: "id", outputPath: [], results: [output[1], output[0]],
  });
});
