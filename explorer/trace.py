"""Read Catala traces and extract evidence for guided path nodes."""

from decimal import Decimal
from pathlib import Path
from typing import Any

from .corpus import Corpus
from .json_types import JsonObject


def find_event(
    event: JsonObject, name: str, kind: str | None = None
) -> JsonObject | None:
    items: list[JsonObject] = event.get("trace", [])
    for item in items:
        if item["element"].get("name") == name and (
            kind is None or item["element"]["kind"] == kind
        ):
            return item
        found = find_event(item, name, kind)
        if found is not None:
            return found
    return None


def clean(data: Any) -> Any:
    """Remove Catala's internal default-calculus wrappers and keep typed values."""
    if isinstance(data, dict):
        for tag in ("Present", "Présent"):
            # Trace-only wrappers have a value and a source position. Catala
            # optional values also use Present/Présent with a scalar payload.
            if (
                set(data) == {tag}
                and isinstance(data[tag], list)
                and len(data[tag]) == 2
            ):
                payload, position = data[tag]
                if isinstance(position, dict) and {"file", "start"} <= position.keys():
                    return clean(payload)
        return {key: clean(item) for key, item in data.items()}
    if isinstance(data, list):
        return [clean(item) for item in data]
    return data


def scope_inputs(event: JsonObject, skip: tuple[str, ...] = ()) -> JsonObject:
    return {
        item["element"]["name"]: clean(item["value"])
        for item in event["trace"]
        if item["element"]["kind"] == "scope_var"
        and item["element"]["input"] != "no_input"
        and item["element"]["name"] not in skip
    }


def call_sequence(
    event: JsonObject, roots: tuple[Path, ...], binding: str | None = None
) -> JsonObject:
    """Keep distinct scope invocations and the nesting recorded by Catala."""
    result = {
        "scope": event["element"]["name"],
        "binding": binding,
        "inputs": scope_inputs(event),
        "outputs": clean(event["value"]),
        "children": child_calls(event, roots),
    }
    position = event["pos"]
    candidate = Path(position["file"])
    for root in roots:
        source = (root / candidate).resolve()
        if source.is_relative_to(root) and source.is_file():
            result["source"] = {
                "file": source.relative_to(root).as_posix(),
                "line": position["start"]["line"],
            }
            break
    return result


def child_calls(
    event: JsonObject, roots: tuple[Path, ...], binding: str | None = None
) -> list[JsonObject]:
    calls = []
    for child in event.get("trace", []):
        metadata = child["element"]
        if metadata["kind"] == "scope_call":
            calls.append(call_sequence(child, roots, binding))
        else:
            local = metadata["name"] if metadata["kind"] == "scope_var" else binding
            calls.extend(child_calls(child, roots, local))
    return calls


def entry(
    value: object,
    event: JsonObject | None = None,
    *,
    status: str = "evaluated",
    inputs: JsonObject | None = None,
    position: JsonObject | None = None,
) -> JsonObject:
    if position is None and event is not None:
        position = event["pos"]
        raw = event["value"]
        if isinstance(raw, dict):
            for tag in ("Present", "Présent"):
                wrapped = raw.get(tag)
                if (
                    isinstance(wrapped, list)
                    and len(wrapped) == 2
                    and isinstance(wrapped[1], dict)
                ):
                    if {"file", "start"} <= wrapped[1].keys():
                        position = wrapped[1]
    return {
        "value": value,
        "status": status,
        "inputs": inputs or {},
        "location": position,
    }


def at(file: str, line: int, end: int | None = None, *headings: str) -> JsonObject:
    return {
        "file": file,
        "start": {"line": line},
        "end": {"line": end or line},
        "law_headings": list(headings),
    }


def excerpt(position: JsonObject, roots: tuple[Path, ...]) -> JsonObject | None:
    file = Path(position["file"])
    for root in roots:
        resolved = (root / file).resolve()
        if resolved.is_relative_to(root) and resolved.is_file():
            lines = resolved.read_text(encoding="utf-8").splitlines()
            start = position["start"]["line"]
            end = min(len(lines), position["end"]["line"] + 3, start + 24)
            first = max(1, start - 3)
            return {
                "file": resolved.relative_to(root).as_posix(),
                "line": start,
                "first": first,
                "heading": " › ".join(reversed(position.get("law_headings", []))),
                "text": "\n".join(lines[first - 1 : end]),
            }
    return None


def gate(condition: bool) -> str:
    return "open" if condition else "closed"


def follow_trace(root: JsonObject, path: list[str]) -> JsonObject | None:
    event: JsonObject | None = root
    for name in path:
        if event is None:
            break
        # Prefer direct events so repeated scope calls can be addressed by
        # their local binding before diving into another call's trace.
        items: list[JsonObject] = event.get("trace", [])
        direct_matches = (item for item in items if item["element"].get("name") == name)
        event = next(direct_matches, None) or find_event(event, name)
    return event


def projection_path(value: Any, path: list[str]) -> Any:
    for key in path:
        if not isinstance(value, dict):
            return None
        value = value.get(key)
    return value


def projection_value(spec: Any, bindings: JsonObject) -> Any:
    """Resolve presentation metadata against recorded Catala events and values."""
    if not isinstance(spec, dict):
        return spec
    if len(spec) != 1 or not (operation := next(iter(spec))).startswith("$"):
        return {key: projection_value(value, bindings) for key, value in spec.items()}
    argument = spec[operation]
    match operation:
        case "$event":
            base, *path = argument
            event = bindings[base]
            return follow_trace(event, path) if event is not None else None
        case "$ref":
            name, *path = argument
            return projection_path(bindings[name], path)
        case "$value":
            name, *path = argument
            event = bindings[name]
            return (
                projection_path(clean(event["value"]), path)
                if event is not None
                else None
            )
        case "$inputs":
            return scope_inputs(bindings[argument])
        case "$bool":
            return bool(projection_value(argument, bindings))
        case "$if":
            condition, yes, no = argument
            return projection_value(
                yes if projection_value(condition, bindings) else no, bindings
            )
        case "$column":
            rows, key = argument
            return [row[key] for row in projection_value(rows, bindings)]
        case "$rows":
            rows, *keys = argument
            return [
                {key: row[key] for key in keys}
                for row in projection_value(rows, bindings)
            ]
        case "$sum":
            return str(
                sum(Decimal(value) for value in projection_value(argument, bindings))
            )
        case "$merge":
            return {
                key: value
                for item in argument
                for key, value in projection_value(item, bindings).items()
            }
    raise ValueError(f"Unknown trace projection operation {operation!r}.")


def project_configured(
    projection: JsonObject,
    scenario: JsonObject,
    roots: tuple[Path, ...],
    facts: JsonObject,
) -> dict[str, JsonObject]:
    bindings = {"root": scenario}
    for name, expression in projection["bindings"].items():
        bindings[name] = projection_value(expression, bindings)
    nodes = {name: entry(value) for name, value in facts.items()}
    for name, spec in projection["nodes"].items():
        event = bindings[spec["event"]] if "event" in spec else None
        observed = (
            projection_value(spec["value"], bindings)
            if "value" in spec
            else clean(event["value"])
            if event is not None
            else None
        )
        status = projection_value(spec.get("status", "evaluated"), bindings)
        if isinstance(status, bool):
            status = gate(status)
        if (state_fields := spec.get("state_fields")) and isinstance(observed, dict):
            state = next(
                (observed[key] for key in state_fields if key in observed), None
            )
            status = projection["states"].get(state, "closed")
        source = spec.get("source")
        location = (
            at(
                source["file"],
                source["line"],
                source.get("end"),
                *source.get("headings", ()),
            )
            if source
            else None
        )
        evidence = entry(
            observed,
            event,
            status=status,
            inputs=projection_value(spec.get("inputs", {}), bindings),
            position=location,
        )
        if position := evidence.pop("location"):
            evidence["source"] = excerpt(position, roots)
        nodes[name] = evidence
    return nodes


def project_import(
    corpus: Corpus, scenario: JsonObject, module: Path, facts: JsonObject
) -> dict[str, JsonObject]:
    nodes = {}
    for node in corpus.config["nodes"]:
        if "field" in node:
            field = node["field"]
            evidence = (
                entry(facts[field])
                if field in facts
                else entry(None, status="not_observed")
            )
        else:
            event = follow_trace(scenario, node["trace"])
            observed: Any = clean(event["value"]) if event is not None else None
            try:
                for key in node.get("value_path", ()):
                    observed = observed[key]
            except (TypeError, KeyError):
                event = None
                observed = None
            if event is None:
                status = "not_evaluated"
            elif isinstance(observed, str) and observed in node.get("states", {}):
                status = node["states"][observed]
            elif node["kind"] == "gate" and type(observed) is bool:
                status = gate(observed)
            else:
                status = "evaluated"
            inputs = {}
            if event is not None and event["element"]["kind"] == "scope_call":
                inputs = scope_inputs(event)
            for label, path in node.get("inputs", {}).items():
                actual = follow_trace(scenario, path)
                if actual is not None:
                    inputs[label] = clean(actual["value"])
            loc = node.get("source")
            location = at(loc["file"], loc["line"], loc.get("end")) if loc else None
            evidence = entry(
                observed, event, status=status, inputs=inputs, position=location
            )
        position = evidence.pop("location")
        if position:
            if position["file"] == str(module):
                position = {**position, "file": corpus.config["fixture"]}
            evidence["source"] = excerpt(position, (corpus.root,))
        nodes[node["id"]] = evidence
    return nodes
