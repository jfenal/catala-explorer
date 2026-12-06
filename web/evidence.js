import {statuses} from "./graph.js";
import {identifierLabel} from "./ui.jsx";

export function format(value, currency, locale = "en-US") {
  if (value === null || value === undefined) return "—";
  if (currency) {
    return new Intl.NumberFormat(locale, {style: "currency", currency}).format(value);
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function summarize(demo, auto, node, evidence) {
  const {status, value} = evidence;
  if (status === "not_evaluated" || status === "not_observed" || status === "not_applicable" || status === "inactive" || status === "missing") {
    return statuses[status];
  }
  if (node.summary === "condition" ||
      (node.kind === "gate" || auto && node.kind !== "input") && typeof value === "boolean") {
    return statuses[status];
  }
  if (node.summary && typeof node.summary === "object") {
    const {path = [], labels, count, separator, humanize} = node.summary;
    const displayed = path.reduce((current, key) => current?.[key], value);
    if (labels && Object.hasOwn(labels, displayed)) return labels[displayed];
    if (count && Array.isArray(displayed)) return `${displayed.length} ${displayed.length === 1 ? count.one : count.other}`;
    if (separator && Array.isArray(displayed)) return displayed.map(item => format(item, node.currency, demo.locale)).join(separator);
    return format(humanize ? identifierLabel(displayed) : displayed, node.currency, demo.locale);
  }
  if (node.field) {
    const field = demo.fields.find(item => item.id === node.field);
    return format(value, field.currency, demo.locale);
  }
  if (value && typeof value === "object") return statuses[status];
  return format(value, node.currency, demo.locale);
}
