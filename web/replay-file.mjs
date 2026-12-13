const format = "catala-explorer-replay";

export function replayScope({corpus, file, scope, guided}) {
  return {corpus, file, scope, guided: Boolean(guided)};
}

export function sameReplayScope(left, right) {
  return left.corpus === right.corpus && left.file === right.file && left.scope === right.scope && left.guided === right.guided;
}

export function encodeReplay(target, facts) {
  return JSON.stringify({format, version: 1, target: replayScope(target), facts}, null, 2) + "\n";
}

export function decodeReplay(text) {
  const replay = JSON.parse(text);
  if (replay?.format !== format || replay.version !== 1) {
    throw new Error("Choose a version 1 Catala Explorer replay file.");
  }
  const {target, facts} = replay;
  if (!target || !["corpus", "file", "scope"].every(key => typeof target[key] === "string" && target[key].trim())
      || typeof target.guided !== "boolean" || !facts || typeof facts !== "object" || Array.isArray(facts)) {
    throw new Error("The replay file must contain a corpus, source file, scope, and input object.");
  }
  return {target: replayScope(target), facts};
}
