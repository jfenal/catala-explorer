"""Export recorded inputs from Catala test scopes as replay cases."""

import argparse
import json
from collections.abc import Iterator, Sequence
from contextlib import closing
from pathlib import Path

from .engine import Explorer, InputError, ReplayError
from .json_types import JsonObject

MAX_CASES = 36  # Replay experiments accepts up to 36 cases in one file.


def matching_calls(call: JsonObject, scope: str) -> Iterator[JsonObject]:
    if call["scope"] == scope:
        yield call
    for child in call["children"]:
        yield from matching_calls(child, scope)


def export_test_cases(
    explorer: Explorer,
    corpus: str,
    file: str,
    scope: str,
    requested: Sequence[str] = (),
) -> list[JsonObject]:
    available = explorer.test_scopes(corpus, file)
    unknown = set(requested) - available
    if unknown:
        raise InputError(
            "These scopes are not marked #[test]: " + ", ".join(sorted(unknown))
        )
    cases: list[JsonObject] = []
    for test in dict.fromkeys(requested or sorted(available)):
        try:
            replay = explorer.replay_scope(corpus, file, test, {})
        except ReplayError as error:
            raise ReplayError(f"{file}#{test}: {error}") from error
        calls = list(matching_calls(replay["calls"], scope))
        if requested and not calls:
            raise InputError(f"{file}#{test} did not call {scope}.")
        for index, call in enumerate(calls, start=1):
            label = test if len(calls) == 1 else f"{test} ({index})"
            cases.append(
                {"label": label, "source": f"{file}#{test}", "facts": call["inputs"]}
            )
        if len(cases) > MAX_CASES:
            raise InputError(
                f"Select tests that yield at most {MAX_CASES} cases per file."
            )
    if not cases:
        raise InputError(f"No annotated tests in {file} called {scope}.")
    return cases


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument(
        "--corpus", type=Path, help="Directory of a local Catala corpus"
    )
    source.add_argument("--catalog", help="ID of a bundled corpus or loaded pack")
    parser.add_argument("--examples", type=Path, help="Local catala-examples checkout")
    parser.add_argument(
        "--pack",
        action="append",
        type=Path,
        default=[],
        help="Load a local corpus pack manifest (repeatable)",
    )
    parser.add_argument(
        "--scope", required=True, help="Scope whose recorded inputs to export"
    )
    parser.add_argument(
        "--test", action="append", default=[], help="Test scope to include (repeatable)"
    )
    parser.add_argument(
        "file", help="Corpus-relative Catala source containing the tests"
    )
    args = parser.parse_args()
    try:
        with closing(
            Explorer(
                args.examples, [args.corpus] if args.corpus else [], packs=args.pack
            )
        ) as explorer:
            corpus = "local-1" if args.corpus else args.catalog
            if corpus not in explorer.demos:
                raise InputError(f"Unknown corpus: {corpus}")
            cases = export_test_cases(
                explorer, corpus, args.file, args.scope, args.test
            )
    except (OSError, ValueError, ReplayError) as error:
        parser.error(str(error))
    print(json.dumps(cases, ensure_ascii=False, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
