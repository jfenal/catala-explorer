import {diffFields} from "./replay-comparison.mjs";

const format = "catala-explorer-replay";

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validPath(path) {
  return Array.isArray(path) && typeof path[0] === "string" && path.every(key =>
    typeof key === "string" ? key.length > 0 : Number.isSafeInteger(key) && key >= 0);
}

function provenanceOf(value) {
  return {
    revision: typeof value?.revision === "string" ? value.revision : null,
    compiler_version: typeof value?.compiler_version === "string" ? value.compiler_version : null,
    working_tree_dirty: typeof value?.working_tree_dirty === "boolean" ? value.working_tree_dirty : null,
  };
}

export function replayScope({corpus, file, scope, guided}) {
  return {corpus, file, scope, guided: Boolean(guided)};
}

export function sameReplayScope(left, right) {
  return left.corpus === right.corpus && left.file === right.file && left.scope === right.scope && left.guided === right.guided;
}

export function encodeReplay(target, facts, expectations = [], provenance) {
  const replay = {format, version: expectations.length ? 2 : 1, target: replayScope(target), facts};
  if (expectations.length) Object.assign(replay, {expectations, provenance: provenanceOf(provenance)});
  return JSON.stringify(replay, null, 2) + "\n";
}

export function decodeReplay(text) {
  const replay = JSON.parse(text);
  if (replay?.format !== format || ![1, 2].includes(replay.version)) {
    throw new Error("Choose a version 1 or 2 Catala Explorer replay file.");
  }
  const {target, facts} = replay;
  if (!target || !["corpus", "file", "scope"].every(key => typeof target[key] === "string" && target[key].trim())
      || typeof target.guided !== "boolean" || !record(facts)) {
    throw new Error("The replay file must contain a corpus, source file, scope, and input object.");
  }
  const normalized = {target: replayScope(target), facts};
  if (replay.version === 1) return normalized;
  const {expectations, provenance} = replay;
  if (!Array.isArray(expectations) || !expectations.length || !expectations.every(entry =>
    record(entry) && validPath(entry.path) && Object.hasOwn(entry, "value"))) {
    throw new Error("The replay file must list an output path and value for each expectation.");
  }
  if (new Set(expectations.map(entry => JSON.stringify(entry.path))).size !== expectations.length) {
    throw new Error("The replay file lists the same output path more than once.");
  }
  return {...normalized, expectations: expectations.map(({path, value}) => ({path, value})), provenance: provenanceOf(provenance)};
}

export function outputAt(outputs, path) {
  let value = outputs;
  for (const key of path) {
    if (typeof key === "number" ? !Array.isArray(value) : !record(value)) return undefined;
    if (!Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}

export function replayResults(expectations, outputs) {
  return expectations.map(({path, value}) => ({
    path,
    changes: diffFields(value, outputAt(outputs, path)).map(change => ({...change, path: [...path, ...change.path]})),
  }));
}
