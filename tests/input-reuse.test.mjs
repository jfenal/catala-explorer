import assert from "node:assert/strict";
import {test} from "node:test";
import {decodeReplay, encodeReplay, replayResults, sameReplayScope} from "../web/replay-file.mjs";
import {matchColumns, spreadsheetRows} from "../web/spreadsheet.mjs";

test("reads CSV and spreadsheet tabs with quotes, line breaks and blank cells", () => {
  assert.deepEqual(spreadsheetRows('Title,Count\r\n"One, two",3\r\n"A ""quoted""\nvalue",\r\n'), [
    ["Title", "Count"], ["One, two", "3"], ['A "quoted"\nvalue', ""],
  ]);
  assert.deepEqual(spreadsheetRows('\uFEFF\nCount\tElapsed\n3\t"{""days"": 8}"'), [
    ["Count", "Elapsed"], ["3", '{"days": 8}'],
  ]);
  assert.throws(() => spreadsheetRows('Title\n"unclosed'), /quoted cell/);
});

test("matches headings in spreadsheet order and leaves unknown columns unmapped", () => {
  assert.deepEqual(matchColumns(["Start Date", "Unknown", "QUANTITY", "Quantity"], ["quantity", "start_date"]), [
    "start_date", "", "quantity", "",
  ]);
});

test("round-trips replay facts and scope without including other workspace state", () => {
  const target = {corpus: "synthetic", file: "example.catala_en", scope: "Example", guided: false};
  const facts = {size: "9007199254740993", options: [{duration: {days: 8}}]};
  const replay = decodeReplay(encodeReplay({...target, baseline: "session-draft"}, facts));
  assert.deepEqual(replay, {target, facts});
  assert.ok(sameReplayScope(target, replay.target));
  assert.ok(!sameReplayScope({...target, guided: true}, replay.target));
  assert.throws(() => decodeReplay(encodeReplay(target, [])), /input object/);
  assert.throws(() => decodeReplay('{"format":"catala-explorer-replay","version":3}'), /version 1 or 2/);
});

test("v2 captures selected outputs and compares nested changes without comparing sibling outputs", () => {
  const target = {corpus: "synthetic", file: "example.catala_en", scope: "Example", guided: false};
  const expectations = [{path: ["assessment", "items"], value: [{qualified: true}, {qualified: true}]}];
  const provenance = {revision: "abc123", compiler_version: "1.3.2", working_tree_dirty: false};
  const replay = decodeReplay(encodeReplay(target, {}, expectations, {...provenance, file: "ignored"}));
  assert.deepEqual(replay, {target, facts: {}, expectations, provenance});
  assert.deepEqual(replayResults(expectations, {assessment: {items: [{qualified: false}], other: 42}}), [{
    path: ["assessment", "items"],
    changes: [
      {path: ["assessment", "items", 0, "qualified"], baseline: true, current: false},
      {path: ["assessment", "items", 1], baseline: {qualified: true}, current: undefined},
    ],
  }]);
  assert.throws(() => decodeReplay(encodeReplay(target, {}, [...expectations, ...expectations])), /same output path/);
});
