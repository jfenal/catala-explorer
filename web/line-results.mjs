const negativeZero = Symbol("negative zero");

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function scalarKey(value) {
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    return Object.is(value, -0) ? negativeZero : value;
  }
  return undefined;
}

function uniqueKeys(records, field) {
  const keys = new Map();
  for (const [index, row] of records.entries()) {
    if (!Object.hasOwn(row, field)) return null;
    const key = scalarKey(row[field]);
    if (key === undefined || keys.has(key)) return null;
    keys.set(key, index);
  }
  return keys;
}

function* recordedArrays(value, path = []) {
  if (Array.isArray(value)) {
    yield [value, path];
    for (const [index, item] of value.entries()) yield* recordedArrays(item, [...path, index]);
  } else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) yield* recordedArrays(item, [...path, key]);
  }
}

/**
 * Find an observed one-to-one row match using exact, unique scalar values.
 * A match describes the recorded values and does not establish causal lineage.
 */
export function matchLineResults(rows, output) {
  if (!Array.isArray(rows) || !rows.length || !rows.every(isRecord)) return null;
  const inputKeys = Object.keys(rows[0]).flatMap(field => {
    const keys = uniqueKeys(rows, field);
    return keys ? [{field, keys}] : [];
  });
  if (!inputKeys.length) return null;

  let match = null;
  for (const [records, outputPath] of recordedArrays(output)) {
    if (records.length !== rows.length || !records.every(isRecord)) continue;
    let assignment = null;
    let fieldForAssignment;
    for (const {field, keys} of inputKeys) {
      const observed = uniqueKeys(records, field);
      if (!observed || [...keys.keys()].some(key => !observed.has(key))) continue;
      const order = [...keys.keys()].map(key => observed.get(key));
      if (assignment && assignment.some((index, row) => order[row] !== index)) return null;
      assignment = order;
      fieldForAssignment ??= field;
    }
    if (assignment) {
      if (match) return null;
      match = {field: fieldForAssignment, outputPath, results: assignment.map(index => records[index])};
    }
  }
  return match;
}
