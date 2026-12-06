export const maxCases = 36;
export const maxSamples = 6;

function resolve(root, spec) {
  const seen = new Set();
  while (spec?.$ref?.startsWith("#/") && !seen.has(spec.$ref)) {
    seen.add(spec.$ref);
    spec = spec.$ref.slice(2).split("/").reduce(
      (value, key) => value?.[key.replaceAll("~1", "/").replaceAll("~0", "~")], root);
  }
  return spec ?? {};
}

function selectBranch(root, alternatives, value) {
  return alternatives.map(spec => resolve(root, spec)).find(spec => {
    if (spec.enum) return spec.enum.some(option => sameValue(option, value));
    if (spec.oneOf) return Boolean(selectBranch(root, spec.oneOf, value));
    if (spec.type === "object") return value !== null && typeof value === "object" && !Array.isArray(value)
      && (spec.required ?? []).every(key => Object.hasOwn(value, key));
    if (spec.type === "array") return Array.isArray(value);
    if (spec.type === "integer") return Number.isSafeInteger(value);
    return spec.type === "null" ? value === null : typeof value === spec.type;
  });
}

function describeLeaf(root, spec, value) {
  const alternatives = spec.oneOf?.map(branch => resolve(root, branch)) ?? [];
  const types = alternatives.map(branch => branch.type);
  const date = spec.format === "date" || alternatives.some(branch => branch.type === "string"
      && (branch.format === "date" || branch.description?.includes("YYYY-MM-DD")));
  if (date) {
    if (typeof value === "string" || value === undefined) return {kind: "date"};
    if (value && ["year", "month", "day"].every(key => Number.isInteger(value[key]))) {
      const {year, month, day} = value;
      return {kind: "date", dateObject: true,
        raw: [String(year).padStart(4, "0"), String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-")};
    }
  }
  const numeric = ["integer", "number"].includes(spec.type) ? spec.type
    : types.includes("number") ? "number" : types.includes("integer") ? "integer" : null;
  const exact = Boolean(numeric && types.includes("string") && types.every(type => ["number", "integer", "string"].includes(type)));
  if (numeric && (!alternatives.length || exact)) {
    return {kind: numeric, exact: exact && typeof value !== "number", min: spec.minimum, max: spec.maximum};
  }
  if (spec.type === "boolean") return {kind: "boolean", choices: [true, false]};
  if (spec.enum || alternatives.length && alternatives.every(branch => branch.enum)) {
    return {kind: "choice", choices: spec.enum ?? alternatives.flatMap(branch => branch.enum)};
  }
  const branch = selectBranch(root, alternatives, value);
  return branch ? describeLeaf(root, branch, value) : null;
}

function nestedFields(root, spec, value, path, label) {
  const shape = resolve(root, spec);
  const leaf = describeLeaf(root, shape, value);
  if (leaf) return [{...leaf, label, path, value}];
  if (Array.isArray(value)) {
    const branch = selectBranch(root, shape.oneOf ?? [], value);
    return value.flatMap((item, index) => nestedFields(root, shape.items ?? branch?.items, item, [...path, index], `${label}[${index + 1}]`));
  }
  if (value !== null && typeof value === "object") {
    const branch = selectBranch(root, shape.oneOf ?? [], value);
    if (branch) return nestedFields(root, branch, value, path, label);
    const keys = new Set([...Object.keys(shape.properties ?? {}), ...Object.keys(value)]);
    return [...keys].flatMap(key => nestedFields(root, shape.properties?.[key],
      Object.hasOwn(value, key) ? value[key] : undefined, [...path, key], `${label} · ${key}`));
  }
  if (typeof value === "number") return [{kind: Number.isInteger(value) ? "integer" : "number", label, path, value}];
  if (typeof value === "boolean") return [{kind: "boolean", choices: [true, false], label, path, value}];
  if (shape.type === "string" || typeof value === "string") return [{kind: "string", label, path, value}];
  return [];
}

export function discoverExperimentFields(demo, facts) {
  const root = demo.input_schema;
  const properties = resolve(root, root).properties ?? {};
  return demo.fields.flatMap(field => {
    const value = Object.hasOwn(facts, field.id) ? facts[field.id] : undefined;
    const path = [field.id];
    const label = field.label ?? field.id;
    if (!field.type || field.type === "json") return nestedFields(root, properties[field.id], value, path, label);
    const choices = field.type === "boolean" ? [true, false] : field.options?.map(option => option.value);
    return [{kind: field.type, min: field.min, max: field.max, choices, path, label, value}];
  }).map(field => ({...field, key: JSON.stringify(field.path)}));
}

export function replaceFact(facts, path, value) {
  const [key, ...rest] = path;
  const next = rest.length ? replaceFact(facts[key], rest, value) : value;
  if (!Array.isArray(facts)) return {...facts, [key]: next};
  const result = facts.slice();
  result[key] = next;
  return result;
}

export function isRangeField(field) {
  return ["date", "number", "integer"].includes(field.kind);
}

export function encodeCandidate(field, value) {
  if (!field.dateObject) return value;
  const [year, month, day] = value.split("-").map(Number);
  return {year, month, day};
}

function dateValue(value) {
  const time = Date.parse(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(time)
      || new Date(time).toISOString().slice(0, 10) !== value) {
    throw new Error("Enter calendar dates in YYYY-MM-DD format.");
  }
  return BigInt(time / 86400000);
}

function decimalValue(value, scale) {
  const [whole, fraction = ""] = value.replace(/^[+-]/, "").split(".");
  return BigInt(whole + fraction.padEnd(scale, "0")) * (value.startsWith("-") ? -1n : 1n);
}

function decimalText(value, scale) {
  const sign = value < 0n ? "-" : "";
  const digits = (value < 0n ? -value : value).toString().padStart(scale + 1, "0");
  return sign + (scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}`.replace(/\.?0+$/, "") : digits);
}

export function rangeValues(field, from, to, count) {
  if (!Number.isInteger(count) || count < 2 || count > maxSamples) throw new Error(`Use 2 to ${maxSamples} samples per field.`);
  if (field.kind === "date") {
    const start = dateValue(from);
    const end = dateValue(to);
    if (start > end || field.min && from < field.min || field.max && to > field.max) {
      throw new Error("Enter an increasing date range within the field bounds.");
    }
    return interpolate(start, end, count).map(day => new Date(Number(day) * 86400000).toISOString().slice(0, 10));
  }
  const pattern = field.kind === "integer" ? /^[+-]?\d+$/ : /^[+-]?\d+(?:\.\d+)?$/;
  if ([from, to].some(value => value.length > 128 || !pattern.test(value))) throw new Error("Enter numeric range bounds.");
  const scale = field.kind === "integer" ? 0 : Math.max(...[from, to, field.min, field.max]
    .map(value => String(value ?? "").split(".")[1]?.length ?? 0)) + 3;
  const start = decimalValue(from, scale);
  const end = decimalValue(to, scale);
  if (start > end || field.min !== undefined && start < decimalValue(String(field.min), scale)
      || field.max !== undefined && end > decimalValue(String(field.max), scale)) {
    throw new Error("Enter an increasing numeric range within the field bounds.");
  }
  const values = interpolate(start, end, count).map(value => decimalText(value, scale));
  if (field.exact) return values;
  return [...new Set(values.map(value => numericCandidate(field, value)))];
}

function interpolate(start, end, count) {
  const segments = BigInt(count - 1);
  return [...new Set(Array.from({length: count}, (_, index) =>
    start + ((end - start) * BigInt(index) + segments / 2n) / segments))];
}

function numericCandidate(field, value) {
  const number = Number(value);
  if (!Number.isFinite(number) || field.kind === "integer" && !Number.isSafeInteger(number)) {
    throw new Error("This range exceeds the supported JSON number precision.");
  }
  return number;
}

export function parseCandidates(text, field) {
  const values = text.trim().split("\n").map(line => line.trim()).filter(Boolean);
  if (!values.length || values.length > maxCases) throw new Error(`Enter 1 to ${maxCases} candidate values.`);
  return [...new Set(values.map(value => {
    if (isRangeField(field)) return rangeValues(field, value, value, 2)[0];
    return value;
  }))].map(value => encodeCandidate(field, value)).filter(value => !sameValue(value, field.value));
}

function compareValue(value) {
  if (Array.isArray(value)) return value.map(compareValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, compareValue(value[key])]));
  }
  return value;
}

export function sameValue(first, second) {
  return JSON.stringify(compareValue(first)) === JSON.stringify(compareValue(second));
}

export function outcomeSignature(evidence) {
  return JSON.stringify([evidence?.status, compareValue(evidence?.value)]);
}

const unobserved = new Set(["missing", "not_evaluated", "not_observed", "not_applicable", "inactive"]);

export function observedOutcome(evidence) {
  return Boolean(evidence && !unobserved.has(evidence.status));
}

export function changedScopes(first, second) {
  const scopes = new Set();
  function compare(before, after, parent) {
    const call = after ?? before;
    if (!call) return;
    const label = [...parent, [call.binding, call.scope].filter(Boolean).join(" · ")];
    if (!before || !after || !sameValue(before.outputs, after.outputs)) scopes.add(label.join(" / "));
    const children = current => {
      const index = new Map();
      return new Map((current?.children ?? []).map(child => {
        const name = JSON.stringify([child.binding, child.scope]);
        const occurrence = (index.get(name) ?? 0) + 1;
        index.set(name, occurrence);
        return [JSON.stringify([name, occurrence]), child];
      }));
    };
    const a = children(before);
    const b = children(after);
    for (const key of new Set([...a.keys(), ...b.keys()])) compare(a.get(key), b.get(key), label);
  }
  compare(first, second, []);
  return [...scopes];
}

export function parseCaseFile(text, factNames) {
  const content = JSON.parse(text, (_, value) => {
    if (typeof value === "number" && (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw new Error("Use JSON strings for exact Catala values outside the safe number range.");
    }
    return value;
  });
  const items = content?.cases ?? content;
  if (!Array.isArray(items) || !items.length || items.length > maxCases) {
    throw new Error(`Provide a JSON array with 1 to ${maxCases} input objects.`);
  }
  return items.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(`Case ${index + 1} must be an input object.`);
    const keys = Object.keys(item);
    const wrapped = !keys.every(key => factNames?.has(key))
      && keys.every(key => ["facts", "label", "source"].includes(key))
      && (typeof item.label === "string" || typeof item.source === "string")
      && item.facts && typeof item.facts === "object" && !Array.isArray(item.facts);
    return wrapped ? {facts: item.facts, label: item.label || `Case ${index + 1}`, source: item.source}
      : {facts: item, label: `Case ${index + 1}`};
  });
}

export async function evaluateCases(cases, replay, {signal, firstMatch, onProgress}) {
  const results = [];
  for (const item of cases) {
    if (signal.aborted) break;
    let run;
    try {
      run = await replay(item);
      results.push({...item, run});
    } catch (error) {
      if (signal.aborted) break;
      results.push({...item, error: error.message});
    }
    onProgress?.(results.length);
    if (run && firstMatch?.(run)) break;
  }
  return results;
}
