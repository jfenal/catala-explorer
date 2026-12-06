"""Discover Catala sources and read optional data-only scenario manifests."""

from __future__ import annotations

import json
import os
import re
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Self

from .json_types import JsonObject

CATALA_FILE = re.compile(r"\.catala_[a-z]{2}(?:\.md)?$")
INCLUDE = re.compile(
    r"^>[ \t]*(?:Include|Inclusion)[ \t]*:[ \t]*(.+?)[ \t]*$", re.MULTILINE
)
IDENTIFIER = re.compile(r"[a-z][a-z0-9_]*$")
SCOPE_NAME = re.compile(r"[^\W\d]\w*$")
CODE_BLOCK = re.compile(
    r"^\x60{3}catala(?:-metadata)?[^\S\n]*\n(.*?)^\x60{3}[^\S\n]*$",
    re.MULTILINE | re.DOTALL,
)
TEST_DECLARATION = re.compile(
    r"^[^\S\n]*#\[[^\S\n]*test[^\S\n]*\]"
    r"(?:\s*#(?:\[[^\]\n]+\]|[^\[\n][^\n]*))*\s*"
    r"[^#:\n]+[ \t]+(?P<scope>[^\W\d]\w*)[^\S\n]*:",
    re.MULTILINE,
)
CHOICE = re.compile(r"[A-Za-z][A-Za-z0-9_.]*$")
IGNORED = {
    "_build",
    "_target",
    "_targets",
    "node_modules",
    "dist",
    "__pycache__",
    "venv",
}
TYPES = {"integer", "date", "boolean", "choice"}
KINDS = {"input", "scope", "gate", "external", "output"}
STATUSES = {
    "open",
    "closed",
    "inactive",
    "not_evaluated",
    "not_applicable",
    "missing",
    "evaluated",
}


def walk_corpus(root: Path) -> Iterator[tuple[Path, list[str]]]:
    for parent, directories, filenames in os.walk(root):
        directories[:] = sorted(
            name
            for name in directories
            if name not in IGNORED and not name.startswith(".")
        )
        yield Path(parent), filenames


def configured_paths(root: Path) -> list[JsonObject]:
    found: dict[str, JsonObject] = {}
    for parent, filenames in walk_corpus(root):
        for filename in sorted(filenames):
            if not filename.endswith(".json"):
                continue
            path = (parent / filename).resolve()
            if not path.is_file() or not path.is_relative_to(root):
                continue
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if not isinstance(data, dict) or not isinstance(data.get("spaces"), list):
                continue
            for space in data["spaces"]:
                if (
                    isinstance(space, dict)
                    and isinstance(space.get("id"), str)
                    and isinstance(space.get("stages"), list)
                    and all(
                        isinstance(stage, dict) and isinstance(stage.get("id"), str)
                        for stage in space["stages"]
                    )
                ):
                    found.setdefault(space["id"], space)
    return list(found.values())


@dataclass
class Corpus:
    root: Path
    files: tuple[str, ...]
    config: JsonObject

    @staticmethod
    def native_catalog(title: str, entry: str, files: tuple[str, ...]) -> JsonObject:
        return {
            "title": title,
            "subtitle": "Explore dependencies",
            "description": "Choose a Catala file and follow its scope and variable dependencies.",
            "entry": entry,
            "files": list(files),
        }

    @staticmethod
    def preferred_entry(files: tuple[str, ...]) -> str:
        sources = [file for file in files if "tests" not in Path(file).parts]
        for file in sources:
            path = Path(file)
            if (
                path.name.split(".catala_", 1)[0].casefold()
                == path.parent.name.casefold()
            ):
                return file
        return (sources or files)[0]

    @staticmethod
    def included_by(root: Path, files: list[str]) -> dict[str, list[str]]:
        paths = {(root / file).resolve(): file for file in files}
        parents: dict[str, list[str]] = {}
        for source, file in paths.items():
            for match in INCLUDE.finditer(source.read_text(encoding="utf-8")):
                target = (source.parent / match[1]).resolve()
                if target in paths:
                    parents.setdefault(paths[target], []).append(file)
        return parents

    @staticmethod
    def is_test_source(file: str) -> bool:
        path = Path(file.casefold())
        stem = path.name.split(".catala_", 1)[0]
        return (
            any(part in {"test", "tests"} for part in path.parts[:-1])
            or stem.startswith("test_")
            or stem.endswith((".test", ".tests", "_test", "_tests"))
        )

    @staticmethod
    def test_scopes(root: Path, file: str) -> set[str]:
        """Find test attributes in the selected compilation unit and its includes."""
        scopes: set[str] = set()
        visited: set[Path] = set()
        pending = [root / file]
        for candidate in pending:
            path = candidate.resolve()
            if path in visited or not path.is_relative_to(root):
                continue
            visited.add(path)
            try:
                source = path.read_text(encoding="utf-8")
            except (OSError, UnicodeError):
                continue
            pending.extend(path.parent / match[1] for match in INCLUDE.finditer(source))
            scopes.update(
                match["scope"]
                for block in CODE_BLOCK.finditer(source)
                for match in TEST_DECLARATION.finditer(block[1])
            )
        return scopes

    @staticmethod
    def scan(root: Path, source: str = ".") -> tuple[str, ...]:
        found = []
        for parent, filenames in walk_corpus(root / source):
            for name in filenames:
                file = parent / name
                if (
                    CATALA_FILE.search(name)
                    and file.is_file()
                    and file.resolve().is_relative_to(root)
                ):
                    found.append(file.relative_to(root).as_posix())
        return tuple(sorted(found))

    @classmethod
    def open(cls, directory: str | Path) -> Self:
        root = Path(directory).expanduser().resolve()
        if not root.is_dir():
            raise ValueError(f"{root} is not a corpus directory.")
        files = cls.scan(root)
        if not files:
            raise ValueError(f"No Catala source files were found in {root}.")
        path = root / "catala-explorer.json"
        if not path.is_file():
            return cls(
                root,
                files,
                cls.native_catalog(root.name, cls.preferred_entry(files), files),
            )
        try:
            config: JsonObject = json.loads(path.read_text(encoding="utf-8"))
            cls.check(config, files, root)
        except (ValueError, KeyError, TypeError, AttributeError) as error:
            raise ValueError(f"{path}: {error}") from error
        config["files"] = [file for file in files if file != config["fixture"]]
        config["defaults"] = {
            field["id"]: field["default"] for field in config.get("fields", [])
        }
        return cls(root, files, config)

    @staticmethod
    def check(config: JsonObject, files: tuple[str, ...], root: Path) -> None:
        if config["entry"] not in files:
            raise ValueError("entry must name a discovered Catala file in the corpus.")
        fixture_path = Path(config["fixture"])
        fixture = (root / fixture_path).resolve()
        if (
            fixture_path.is_absolute()
            or not fixture.is_relative_to(root)
            or not fixture.is_file()
            or not CATALA_FILE.search(fixture.name.removesuffix(".in"))
        ):
            raise ValueError(
                "fixture must name a local Catala file or Catala .in template."
            )
        if config["entry"] == config["fixture"]:
            raise ValueError(
                "Choose the rule source as entry and a separate scenario as fixture."
            )
        if not SCOPE_NAME.fullmatch(config["scope"]):
            raise ValueError("scope must be a Catala scope name.")
        if any(
            not isinstance(config[key], str)
            for key in ("title", "subtitle", "description")
        ):
            raise ValueError("title, subtitle and description must be text.")

        fields = {}
        legacy = fixture_path.suffix == ".in"
        controls = config["fields"] if legacy else config.get("fields", [])
        for field in controls:
            name = field["id"]
            kind = field["type"]
            if not IDENTIFIER.fullmatch(name) or name in fields or kind not in TYPES:
                raise ValueError(f"Invalid or duplicate field {name}.")
            if (
                kind in {"integer", "date"}
                and not field["min"] <= field["default"] <= field["max"]
            ):
                raise ValueError(f"Default for {name} is outside its limits.")
            if kind == "choice":
                options = [option["value"] for option in field["options"]]
                if (
                    not all(CHOICE.fullmatch(value) for value in options)
                    or field["default"] not in options
                ):
                    raise ValueError(
                        f"Provide safe Catala choices and a default for {name}."
                    )
            if kind == "boolean" and type(field["default"]) is not bool:
                raise ValueError(f"Default for {name} must be a boolean.")
            fields[name] = field
        node_ids = set()
        positions = set()
        for node in config["nodes"]:
            name = node["id"]
            column, row = node["column"], node["row"]
            if (
                not IDENTIFIER.fullmatch(name)
                or name in node_ids
                or node["kind"] not in KINDS
            ):
                raise ValueError(f"Invalid or duplicate node {name}.")
            if (
                type(column) is not int
                or type(row) is not int
                or not (0 <= column <= 24 and 0 <= row <= 24)
                or (column, row) in positions
            ):
                raise ValueError(f"Choose an unused grid position for {name}.")
            positions.add((column, row))
            node_ids.add(name)
            node.setdefault("detail", "")
            if "field" in node:
                if (legacy or fields) and node["field"] not in fields:
                    raise ValueError(f"{name} refers to an unknown input field.")
                if node["field"] != name:
                    raise ValueError(
                        f"Input node {name} must have the same ID as its field."
                    )
            else:
                check_trace_path(node["trace"])
                for path in node.get("inputs", {}).values():
                    check_trace_path(path)
                if "value_path" in node:
                    check_trace_path(node["value_path"])
                if set(node.get("states", {}).values()) - STATUSES:
                    raise ValueError(f"{name} maps a result to an unknown status.")
            if "source" in node:
                source = node["source"]
                if (
                    source["file"] not in (*files, config["fixture"])
                    or type(source["line"]) is not int
                    or source["line"] < 1
                ):
                    raise ValueError(
                        f"Use a local source file and a positive line number for {name}."
                    )
        if config["outcome"] not in node_ids:
            raise ValueError("outcome must refer to a node.")
        if set(fields) - node_ids:
            raise ValueError("Each editable field needs a matching graph node.")
        columns = {node["id"]: node["column"] for node in config["nodes"]}
        for edge in config["edges"]:
            if edge["source"] not in node_ids or edge["target"] not in node_ids:
                raise ValueError("An edge refers to an unknown node.")
            if columns[edge["source"]] >= columns[edge["target"]]:
                raise ValueError(
                    "Draw edges left to right by assigning the target a later column."
                )
            if edge.get("when") is not None and edge["when"] not in node_ids:
                raise ValueError("An edge has an unknown condition node.")

    def include_flags(self) -> list[str]:
        directories = sorted({Path(name).parent.as_posix() for name in self.files})
        return [arg for path in directories for arg in ("-I", path)]


def check_trace_path(path: object) -> None:
    if (
        not isinstance(path, list)
        or not path
        or not all(isinstance(part, str) and part for part in path)
    ):
        raise ValueError("Trace paths must be nonempty lists of event names.")
