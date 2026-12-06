"""Load explicitly selected, data-only corpus packs."""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Self

from .corpus import CATALA_FILE, IDENTIFIER, SCOPE_NAME, Corpus
from .json_types import JsonObject


def read_object(path: Path) -> JsonObject:
    data: object = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"{path}: expected a JSON object.")
    return data


def text(value: object, key: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{key} must be a non-empty string.")
    return value


def location(base: Path, value: object, key: str) -> Path:
    return (base / Path(text(value, key)).expanduser()).resolve()


def locations(base: Path, data: JsonObject, key: str) -> tuple[Path, ...]:
    values: object = data.get(key, [])
    if not isinstance(values, list):
        raise ValueError(f"{key} must be an array of paths.")
    return tuple(location(base, value, key) for value in values)


def read_workflows(paths: tuple[Path, ...], files: tuple[str, ...]) -> list[JsonObject]:
    spaces: dict[str, JsonObject] = {}
    available = set(files)
    for path in paths:
        entries: object = read_object(path).get("spaces")
        if not isinstance(entries, list):
            raise ValueError(f"{path}: spaces must be an array.")
        for space in entries:
            if not isinstance(space, dict) or not isinstance(space.get("stages"), list):
                raise ValueError(f"{path}: each space must provide a stages array.")
            name = text(space.get("id"), "space id")
            if name in spaces:
                raise ValueError(f"{path}: duplicate space id {name}.")
            text(space.get("label", name), "space label")
            stage_ids: set[str] = set()
            for stage in space["stages"]:
                if not isinstance(stage, dict):
                    raise ValueError(f"{path}: stages must be objects.")
                stage_id = text(stage.get("id"), "stage id")
                if stage_id in stage_ids:
                    raise ValueError(
                        f"{path}: duplicate stage id {stage_id} in {name}."
                    )
                stage_ids.add(stage_id)
                text(stage.get("label", stage_id), "stage label")
                file, scope = stage.get("file"), stage.get("scope")
                if file is not None and (
                    not isinstance(file, str) or file not in available
                ):
                    raise ValueError(
                        f"{path}: stage {stage_id} names an undiscovered file {file}."
                    )
                if scope is not None and not SCOPE_NAME.fullmatch(
                    text(scope, "stage scope")
                ):
                    raise ValueError(f"{path}: invalid scope for stage {stage_id}.")
                if "kind" in stage:
                    text(stage["kind"], "stage kind")
                fact_paths = stage.get("fact_paths", [])
                if not isinstance(fact_paths, list) or not all(
                    isinstance(item, str) for item in fact_paths
                ):
                    raise ValueError(f"{path}: fact_paths must be an array of strings.")
            spaces[name] = space
    return list(spaces.values())


def read_scenario(
    base: Path, data: object, catalog: JsonObject, files: tuple[str, ...]
) -> tuple[str, str] | None:
    if data is None:
        return None
    if not isinstance(data, dict):
        raise ValueError("scenario must be an object.")
    entry = text(data.get("entry"), "scenario entry")
    if entry not in files:
        raise ValueError("scenario entry must name a discovered source.")
    fixture = location(base, data.get("fixture"), "scenario fixture")
    if not fixture.is_file() or not CATALA_FILE.search(fixture.name):
        raise ValueError("scenario fixture must name an existing Catala file.")
    scope = text(data.get("scope"), "scenario scope")
    if not SCOPE_NAME.fullmatch(scope):
        raise ValueError("scenario scope must be a Catala scope name.")
    config = read_object(location(base, data.get("config"), "scenario config"))
    if (
        not isinstance(config.get("defaults"), dict)
        or not isinstance(config.get("nodes"), list)
        or not isinstance(config.get("projection"), dict)
    ):
        raise ValueError(
            "scenario config must declare defaults, nodes, and a trace projection."
        )
    catalog.update(
        {
            **config,
            "entry": catalog["entry"],
            "files": catalog["files"],
            "scenario_entry": entry,
        }
    )
    return str(fixture), scope


@dataclass
class CorpusPack:
    id: str
    root: Path
    catalog: JsonObject
    replays: tuple[Path, ...]
    spaces: list[JsonObject]
    scenario: tuple[str, str] | None

    @classmethod
    def open(cls, path: str | Path) -> Self:
        manifest = Path(path).expanduser().resolve()
        try:
            data = read_object(manifest)
            version: object = data.get("version")
            if type(version) is not int or version != 1:
                raise ValueError("version must be 1.")
            name = text(data.get("id"), "id")
            if not IDENTIFIER.fullmatch(name):
                raise ValueError(
                    "id must start with a lowercase letter and contain only lowercase letters, digits and underscores."
                )
            root = location(manifest.parent, data.get("root"), "corpus root")
            source = location(root, data.get("sources", "."), "sources")
            if not root.is_dir():
                raise ValueError(f"{root} is not a corpus directory.")
            if not source.is_relative_to(root) or not source.is_dir():
                raise ValueError("sources must name a directory in the corpus.")
            files = Corpus.scan(root, source.relative_to(root).as_posix())
            if not files:
                raise ValueError(f"No Catala sources were found in {source}.")
            title = text(data.get("title", root.name), "title")
            catalog = Corpus.native_catalog(title, Corpus.preferred_entry(files), files)
            replays = locations(manifest.parent, data, "replays")
            if len(set(replays)) != len(replays) or not all(
                path.is_dir() for path in replays
            ):
                raise ValueError("replays must name distinct existing directories.")
            spaces = read_workflows(
                locations(manifest.parent, data, "workflows"), files
            )
            scenario = read_scenario(
                manifest.parent, data.get("scenario"), catalog, files
            )
            catalog["title"] = title
        except (OSError, ValueError) as error:
            raise ValueError(f"{manifest}: {error}") from error
        return cls(name, root, catalog, replays, spaces, scenario)
