"""Extract evidenced input and source locations from local Catala diagnostics."""

import re
from pathlib import Path

from .json_types import JsonObject

_ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
_AT = re.compile(r"At (/[^,\s]+),\s*(.*)")
_TOKEN = re.compile(r"/([\w-]+)|\[(\d+)\]")
_MISSING = re.compile(r"missing object field ([\w-]+)\s*$", re.IGNORECASE)
_SOURCE = re.compile(
    r"^(?:[├╰└]─➤\s+)?(?P<file>[^\n:]+?\.catala_[a-z]{2}(?:\.md)?):"
    r"(?P<line>[1-9]\d*)(?:[.\d-]*):(?:\s*\[\w+\].*)?\s*$",
    re.MULTILINE,
)

InputPath = tuple[str | int, ...]


def _location_tokens(text: str) -> InputPath:
    parts = []
    end = 0
    for token in _TOKEN.finditer(text):
        if token.start() != end:
            return ()
        field, index = token.groups()
        parts.append(field if field is not None else int(index))
        end = token.end()
    return tuple(parts) if end == len(text) else ()


def _has_path(facts: object, path: InputPath) -> bool:
    for part in path:
        if isinstance(part, str) and isinstance(facts, dict) and part in facts:
            facts = facts[part]
        elif isinstance(part, int) and isinstance(facts, list) and part < len(facts):
            facts = facts[part]
        else:
            return False
    return True


def compiler_input_paths(message: str, facts: JsonObject) -> list[str]:
    # Catala prints relative paths inside nested alternatives. The indentation
    # is part of that structure. Skip the schema printed after the diagnostic.
    _, marker, detail = _ANSI.sub("", message).partition("Failed to validate JSON:")
    if not marker:
        return []
    parents: list[tuple[int, InputPath]] = []
    candidates: list[InputPath] = []
    for raw in detail.split("Expected JSON object of the form:", 1)[0].splitlines():
        line = raw.removeprefix("│")
        body = line.lstrip()
        location = _AT.fullmatch(body)
        missing = _MISSING.fullmatch(body)
        if not (location or missing):
            continue
        indent = len(line) - len(body)
        while parents and parents[-1][0] >= indent:
            parents.pop()
        parent = parents[-1][1] if parents else ()
        if location:
            reference = _location_tokens(location[1])
            if not reference:
                continue
            path = parent + reference
            parents.append((indent, path))
            reason = location[2]
            missing = _MISSING.fullmatch(reason)
            if missing is None and _has_path(facts, path):
                candidates.append(path)
        else:
            path = parent
        if (
            missing
            and _has_path(facts, path)
            and not _has_path(facts, (*path, missing[1]))
        ):
            candidates.append((*path, missing[1]))
    if not candidates:
        return []
    longest = max(map(len, candidates))
    best = [path for path in candidates if len(path) == longest]
    common = best[0]
    for index in range(longest):
        if any(path[index] != common[index] for path in best):
            common = common[:index]
            break
    return [".".join(map(str, common))] if common else []


def compiler_source_locations(
    message: str, working_root: Path, corpus_root: Path, files: set[str]
) -> list[JsonObject]:
    locations: dict[tuple[str, int], JsonObject] = {}
    for match in _SOURCE.finditer(_ANSI.sub("", message)):
        file = (working_root / match["file"].strip()).resolve()
        for root in (corpus_root, working_root):
            if not file.is_relative_to(root):
                continue
            relative = file.relative_to(root).as_posix()
            if relative in files and (corpus_root / relative).resolve().is_relative_to(
                corpus_root
            ):
                line = int(match["line"])
                locations[relative, line] = {"file": relative, "line": line}
                break
    return list(locations.values())
