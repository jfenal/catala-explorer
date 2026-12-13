"""Replay a Catala Explorer file and verify its saved output expectations."""

import argparse
import json
from collections.abc import Iterator
from contextlib import closing
from itertools import zip_longest
from pathlib import Path
from typing import NoReturn

from .engine import Explorer, InputError, ReplayError
from .json_types import JsonObject

OutputPath = tuple[str | int, ...]
_MISSING = object()


def _reject_constant(_value: str) -> NoReturn:
    raise ValueError("The replay file contains an invalid JSON number.")


def read_expectations(path: Path) -> JsonObject:
    replay: object = json.loads(
        path.read_text(encoding="utf-8"), parse_constant=_reject_constant
    )
    if not isinstance(replay, dict) or replay.get("format") != "catala-explorer-replay":
        raise ValueError("Choose a Catala Explorer replay file.")
    if replay.get("version") != 2:
        raise ValueError("Export a version 2 replay file with output expectations.")
    target = replay.get("target")
    if (
        not isinstance(target, dict)
        or not all(
            isinstance(target.get(key), str) and target[key].strip()
            for key in ("corpus", "file", "scope")
        )
        or not isinstance(target.get("guided"), bool)
        or not isinstance(replay.get("facts"), dict)
    ):
        raise ValueError("The replay file needs a target scope and an input object.")
    expectations = replay.get("expectations")
    if not isinstance(expectations, list) or not expectations:
        raise ValueError("The replay file has no output expectations.")
    seen: set[OutputPath] = set()
    for entry in expectations:
        if not isinstance(entry, dict) or "value" not in entry:
            raise ValueError("Each expectation needs an output path and value.")
        address = entry.get("path")
        if (
            not isinstance(address, list)
            or not address
            or not isinstance(address[0], str)
            or not all(
                (isinstance(key, str) and key)
                or (type(key) is int and 0 <= key <= 2**53 - 1)
                for key in address
            )
        ):
            raise ValueError("Each expectation needs a valid output path.")
        key_path = tuple(address)
        if key_path in seen:
            raise ValueError(
                "The replay file lists the same output path more than once."
            )
        seen.add(key_path)
    return replay


def _output_at(outputs: object, path: OutputPath) -> object:
    for key in path:
        if isinstance(key, str) and isinstance(outputs, dict):
            outputs = outputs.get(key, _MISSING)
        elif isinstance(key, int) and isinstance(outputs, list) and key < len(outputs):
            outputs = outputs[key]
        else:
            return _MISSING
    return outputs


def _differences(
    expected: object, actual: object, path: OutputPath
) -> Iterator[OutputPath]:
    if isinstance(expected, dict) and isinstance(actual, dict):
        for key in dict.fromkeys([*expected, *actual]):
            yield from _differences(
                expected.get(key, _MISSING), actual.get(key, _MISSING), (*path, key)
            )
    elif isinstance(expected, list) and isinstance(actual, list):
        for index, (left, right) in enumerate(
            zip_longest(expected, actual, fillvalue=_MISSING)
        ):
            yield from _differences(left, right, (*path, index))
    elif isinstance(expected, bool) != isinstance(actual, bool) or expected != actual:
        yield path


def compare_expectations(
    expectations: list[JsonObject], outputs: JsonObject
) -> list[list[OutputPath]]:
    changes = []
    for entry in expectations:
        path = tuple(entry["path"])
        changes.append(
            list(_differences(entry["value"], _output_at(outputs, path), path))
        )
    return changes


def _display_path(path: OutputPath) -> str:
    return "".join(f"[{key}]" if isinstance(key, int) else f".{key}" for key in path)[
        1:
    ]


def replay_outputs(explorer: Explorer, replay: JsonObject) -> JsonObject:
    target = replay["target"]
    corpus = target["corpus"]
    if corpus not in explorer.demos:
        raise InputError("The replay corpus is unavailable.")
    if not target["guided"]:
        run = explorer.replay_scope(
            corpus, target["file"], target["scope"], replay["facts"]
        )
        outputs: JsonObject = run["calls"]["outputs"]
        return outputs
    demo = explorer.demo(corpus)
    if (target["file"], target["scope"]) != (
        demo.get("scenario_entry") or demo["entry"],
        demo.get("scope"),
    ):
        raise InputError("The guided scenario does not match the replay target.")
    run = explorer.evaluate(corpus, replay["facts"])
    outputs = run["calls"].get("outputs")
    if isinstance(outputs, dict) and outputs:
        return outputs
    return {
        node["title"]: run["nodes"][node["id"]]["value"]
        for node in demo.get("nodes", [])
        if (node.get("kind") == "output" or node["id"] == demo.get("outcome"))
        and node["id"] in run["nodes"]
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "file", type=Path, help="A version 2 Catala Explorer replay file"
    )
    parser.add_argument("--examples", type=Path, help="Local catala-examples checkout")
    parser.add_argument(
        "--corpus",
        action="append",
        type=Path,
        default=[],
        help="Local corpus directory (repeatable)",
    )
    parser.add_argument(
        "--pack",
        action="append",
        type=Path,
        default=[],
        help="Local corpus pack (repeatable)",
    )
    args = parser.parse_args()
    try:
        replay = read_expectations(args.file)
        with closing(Explorer(args.examples, args.corpus, packs=args.pack)) as explorer:
            changes = compare_expectations(
                replay["expectations"], replay_outputs(explorer, replay)
            )
    except (OSError, ValueError, ReplayError) as error:
        if isinstance(error, ReplayError):
            parser.error(
                "Catala could not evaluate the replay. Open it in Explorer for the diagnostic."
            )
        parser.error(str(error))
    failed = sum(bool(paths) for paths in changes)
    print(f"{len(changes) - failed} of {len(changes)} expectations passed.")
    for path in dict.fromkeys(path for group in changes for path in group):
        print(f"Changed output: {_display_path(path)}")
    raise SystemExit(1 if failed else 0)


if __name__ == "__main__":
    main()
