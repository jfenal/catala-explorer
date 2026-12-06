"""Views assembled from Catala compiler output and local source metadata."""

from collections import defaultdict, deque
from pathlib import Path
import subprocess

from .json_types import JsonObject
from .trace import at, excerpt

Edge = tuple[str, str]


def working_revision(root: Path) -> JsonObject:
    def git_output(*args: str) -> str | None:
        try:
            result = subprocess.run(
                ["git", "--no-optional-locks", *args],
                cwd=root,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=3,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired):
            return None
        return result.stdout.strip() if result.returncode == 0 else None

    revision = git_output("rev-parse", "--verify", "HEAD")
    status = (
        git_output("status", "--porcelain", "--untracked-files=normal", "--", ".")
        if revision is not None
        else None
    )
    return {
        "revision": revision,
        "working_tree_dirty": bool(status) if status is not None else None,
    }


def exception_tree(data: JsonObject, root: Path) -> JsonObject:
    def location(position: JsonObject) -> JsonObject | None:
        file = Path(position["filename"])
        resolved = (root / file).resolve()
        if not resolved.is_relative_to(root):
            return None
        headings = position.get("law_headings", [])
        start, end = position["start_line"], position["end_line"]
        source = excerpt(at(str(resolved), start, end, *reversed(headings)), (root,))
        if source:
            source.update(
                end_line=end,
                start_column=position["start_column"],
                end_column=position["end_column"],
            )
        return source

    def rule(data: JsonObject) -> JsonObject:
        return {
            "source": location(data["pos"]),
            "condition_text": data.get("condition_text"),
            "condition_source": location(data["condition_pos"])
            if "condition_pos" in data
            else None,
        }

    def tree(data: JsonObject) -> JsonObject:
        return {
            "label": data["label"],
            "rules": [rule(item) for item in data["rules"]],
            "exceptions": [tree(item) for item in data["exceptions"]],
        }

    return {
        "scope": data["scope"],
        "variable": data["variable"],
        "is_condition": data["is_condition"],
        "trees": [tree(item) for item in data["trees"]],
    }


def named_graph(graph: JsonObject) -> tuple[set[str], set[Edge]]:
    names: dict[str, str] = graph["nodes"]
    return set(names.values()), {
        (names[str(link["from"])], names[str(link["to"])]) for link in graph["edges"]
    }


def dependencies(edges: set[Edge]) -> list[JsonObject]:
    return [{"source": source, "target": target} for source, target in sorted(edges)]


def neighborhood(edges: set[Edge], roots: set[str]) -> set[str]:
    result = set(roots)
    for endpoint in (0, 1):
        links: defaultdict[str, set[str]] = defaultdict(set)
        for edge in edges:
            links[edge[endpoint]].add(edge[1 - endpoint])
        queue = deque(roots)
        visited = set(roots)
        while queue:
            node = queue.popleft()
            new = links[node] - visited
            visited.update(new)
            queue.extend(new)
        result.update(visited)
    return result


def corpus_map(graph: JsonObject, file: str, files: list[str]) -> JsonObject:
    source_groups: defaultdict[str, list[str]] = defaultdict(list)
    for source in files:
        source_groups[Path(source).parent.as_posix()].append(source)

    all_names, edges = named_graph(graph["inter_scopes"])
    local_scopes = set(graph["intra_scopes"])
    roots = {name for name in all_names if "." not in name}
    visible = neighborhood(edges, roots)
    imports: defaultdict[str, list[str]] = defaultdict(list)
    for name in sorted(visible):
        if "." in name:
            imports[name.rpartition(".")[0]].append(name)
    return {
        "compiled_file": file,
        "source_groups": [
            {"directory": name, "files": sources}
            for name, sources in sorted(source_groups.items())
        ],
        "units": [
            {
                "name": file,
                "file": file,
                "scopes": sorted(local_scopes),
                "definitions": sorted(roots - local_scopes),
            },
            *(
                {"name": module, "file": None, "scopes": [], "definitions": names}
                for module, names in sorted(imports.items())
            ),
        ],
        "dependencies": dependencies(
            {
                (source, target)
                for source, target in edges
                if {source, target} <= visible
            }
        ),
    }


def scope_comparison(before: JsonObject, after: JsonObject, scope: str) -> JsonObject:
    def nodes_for(graph: JsonObject) -> tuple[set[str], set[Edge]]:
        return named_graph(graph["intra_scopes"].get(scope, {"nodes": {}, "edges": []}))

    def scopes_for(graph: JsonObject) -> tuple[set[str], set[Edge]]:
        names, edges = named_graph(graph["inter_scopes"])
        reachable = neighborhood(edges, {scope}) & names
        return reachable, {
            (source, target)
            for source, target in edges
            if {source, target} <= reachable
        }

    def diff(
        a: tuple[set[str], set[Edge]], b: tuple[set[str], set[Edge]]
    ) -> JsonObject:
        before_names, before_edges = a
        after_names, after_edges = b
        return {
            "added_nodes": sorted(after_names - before_names),
            "removed_nodes": sorted(before_names - after_names),
            "added_dependencies": dependencies(after_edges - before_edges),
            "removed_dependencies": dependencies(before_edges - after_edges),
        }

    return {
        "scope": scope,
        "variables": diff(nodes_for(before), nodes_for(after)),
        "scopes": diff(scopes_for(before), scopes_for(after)),
    }
