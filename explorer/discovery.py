"""Build a replay view from Catala's scope schemas, graph, and runtime trace."""

from collections import Counter, defaultdict
from graphlib import TopologicalSorter
from pathlib import Path

from .json_types import JsonObject

from .trace import clean, entry, excerpt


def resolve_pointer(schema: JsonObject, reference: str) -> JsonObject:
    node = schema
    for part in reference.removeprefix("#/").split("/"):
        node = node[part.replace("~1", "/").replace("~0", "~")]
    return node


def record_schema(schema: JsonObject) -> JsonObject:
    return resolve_pointer(schema, schema["$ref"]) if "$ref" in schema else schema


def describe_field(schema: JsonObject, property_schema: JsonObject) -> str:
    target = (
        resolve_pointer(schema, property_schema["$ref"])
        if "$ref" in property_schema
        else property_schema
    )
    if "title" in target:
        return str(target["title"])
    if "type" in target:
        return str(target["type"])
    return "JSON value"


def scope_signature(input_schema: JsonObject, output_schema: JsonObject) -> JsonObject:
    inputs = record_schema(input_schema)
    outputs = record_schema(output_schema).get("properties", {})
    properties = inputs.get("properties", {})
    required = set(inputs.get("required", ()))
    fields = [
        {
            "id": name,
            "label": name,
            "type": "json",
            "required": name in required,
            "detail": f"{describe_field(input_schema, schema)} · "
            f"{'required' if name in required else 'optional'}",
        }
        for name, schema in properties.items()
    ]
    return {"fields": fields, "input_schema": input_schema, "outputs": list(outputs)}


def describe_scope(
    scope: str, graph: JsonObject, input_schema: JsonObject, output_schema: JsonObject
) -> JsonObject:
    signature = scope_signature(input_schema, output_schema)
    properties = tuple(field["id"] for field in signature["fields"])
    outputs = signature["outputs"]
    names = {f"node-{key}": value for key, value in graph["nodes"].items()}
    # Include declared fields even when the dependency graph has no vertex for them.
    for index, name in enumerate(dict.fromkeys([*properties, *outputs])):
        if name not in names.values():
            names[f"declared-{index}"] = name
    edges = [
        {
            "source": f"node-{link['from']}",
            "target": f"node-{link['to']}",
            "label": "Possible dependency",
        }
        for link in graph["edges"]
    ]
    incoming: dict[str, list[str]] = {key: [] for key in names}
    for edge in edges:
        incoming[edge["target"]].append(edge["source"])
    ranks: dict[str, int] = {}
    rows: Counter[int] = Counter()
    nodes: list[JsonObject] = []
    for key in TopologicalSorter(incoming).static_order():
        name = names[key]
        column = max((ranks[parent] + 1 for parent in incoming[key]), default=0)
        ranks[key] = column
        node = {
            "id": key,
            "title": name,
            "column": column,
            "row": rows[column],
            "kind": "output"
            if name in outputs
            else "input"
            if name in properties
            else "scope",
            "detail": f"{scope} · {name}",
        }
        if name in properties:
            node["field"] = name
        nodes.append(node)
        rows[column] += 1
    outcome = next((node["id"] for node in nodes if node["kind"] == "output"), None)
    if not nodes:
        nodes.append(
            {
                "id": "result",
                "kind": "output",
                "title": scope,
                "column": 0,
                "row": 0,
                "detail": "Scope result.",
            }
        )
    return {
        "scope": scope,
        **signature,
        "defaults": {},
        "nodes": nodes,
        "edges": edges,
        "outcome": outcome or nodes[-1]["id"],
    }


def observe_scope(
    description: JsonObject, scope_trace: JsonObject, root: Path
) -> dict[str, JsonObject]:
    events: defaultdict[str, list[JsonObject]] = defaultdict(list)
    for event in scope_trace.get("trace", []):
        metadata = event["element"]
        if metadata["kind"] == "scope_var":
            events[metadata["name"]].append(event)
    output = clean(scope_trace["value"])
    matches = Counter(node["title"] for node in description["nodes"])
    nodes = {}
    for node in description["nodes"]:
        name = node["title"]
        exact = events[name]
        event = exact[0] if len(exact) == matches[name] == 1 else None
        if node["id"] == "result":
            evidence = entry(output, scope_trace)
        elif node["kind"] == "output" and name in output:
            evidence = observed_value(node, output[name], event)
        elif event is not None:
            evidence = observed_value(node, clean(event["value"]), event)
        else:
            evidence = entry(None, status="not_observed")
        position = evidence.pop("location")
        if position:
            evidence["source"] = excerpt(position, (root,))
        nodes[node["id"]] = evidence

    labels = {node["id"]: node["title"] for node in description["nodes"]}
    for edge in description["edges"]:
        upstream = nodes[edge["source"]]
        if upstream["status"] != "not_observed":
            nodes[edge["target"]]["inputs"][labels[edge["source"]]] = upstream["value"]
    return nodes


def observed_value(
    node: JsonObject, value: object, event: JsonObject | None
) -> JsonObject:
    status = "evaluated"
    if node["kind"] != "input" and type(value) is bool:
        status = "open" if value else "closed"
    return entry(value, event, status=status)
