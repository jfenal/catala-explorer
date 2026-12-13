import json
from contextlib import closing
from http.client import HTTPConnection
from pathlib import Path
from subprocess import CompletedProcess
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

from explorer.engine import Explorer, PROJECT, ReplayError
from explorer.json_types import JsonObject
from explorer.replay_diagnostic import compiler_input_paths, compiler_source_locations
from explorer.server import ExplorerServer


class ReplayDiagnosticTests(unittest.TestCase):
    def test_large_compiler_schema_keeps_the_input_diagnostic(self) -> None:
        message = "Failed to validate JSON:\n  At /count, unexpected string"
        diagnostic = f"{message}\nExpected JSON object of the form:\n" + "schema" * 2000
        process = CompletedProcess(["catala", "interpret"], 123, "", diagnostic)
        with patch("explorer.engine.subprocess.run", return_value=process):
            with self.assertRaises(ReplayError) as caught:
                Explorer._run(["catala", "interpret"], PROJECT)
        error = caught.exception
        self.assertEqual(str(error), message)
        self.assertEqual(
            compiler_input_paths(error.diagnostic, {"count": "bad"}), ["count"]
        )

    def test_resolves_nested_relative_paths_and_array_indices(self) -> None:
        message = """│  Failed to validate JSON:
│    At /selection, no case matched:
│      Missing object field Selected
│      At /Present, no case matched:
│        At /Selected[0][0]/count, no case matched:
│          Unexpected string instead of numeric string
│  Expected JSON object of the form:
│    At /unrelated, no case matched:
"""
        facts = {"selection": {"Present": {"Selected": [[{"count": "bad"}]]}}}
        self.assertEqual(
            compiler_input_paths(message, facts),
            ["selection.Present.Selected.0.0.count"],
        )
        self.assertEqual(
            compiler_input_paths(
                message.replace("/Selected[0][0]/count", "/Selected[0][0]").replace(
                    "no case matched:\n│          Unexpected string instead of numeric string",
                    "missing object field count",
                ),
                {"selection": {"Present": {"Selected": [[{}]]}}},
            ),
            ["selection.Present.Selected.0.0.count"],
        )

    def test_returns_only_locatable_inputs(self) -> None:
        self.assertEqual(
            compiler_input_paths(
                "Failed to validate JSON:\n   Missing object field count", {}
            ),
            ["count"],
        )
        for detail, facts in (
            ("Assertion failed", {"count": 0}),
            ("Failed to validate JSON:\n At /missing[0], invalid", {}),
            ("Failed to validate JSON:\n At /a.b, invalid", {"a.b": 0}),
            (
                "Failed to validate JSON:\n At /x, invalid\n At /y, invalid",
                {"x": 0, "y": 0},
            ),
        ):
            with self.subTest(detail=detail):
                self.assertEqual(compiler_input_paths(detail, facts), [])

    def test_resolves_compiler_shadow_locations_and_excludes_other_files(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            corpus = root / "corpus"
            work = root / "build with spaces"
            corpus.mkdir()
            work.mkdir()
            file = "rule with spaces.catala_en.md"
            (corpus / file).touch()
            (work / file).touch()
            message = (
                f"├─➤ {work / file}:7.3-22:\n"
                f"{corpus / file}:7.3-22: [ERROR] Assertion failed\n"
                f"├─➤ {file}:8.1-9:\n"
                f"├─➤ {root / 'outside.catala_en'}:9.1-5:\n"
                "├─➤ unavailable.catala_en:8.1-9:"
            )
            self.assertEqual(
                compiler_source_locations(message, work, corpus, {file}),
                [{"file": file, "line": 7}, {"file": file, "line": 8}],
            )

    def test_replay_api_returns_input_links_and_source_locations(self) -> None:
        with closing(Explorer(corpora=[PROJECT / "examples/permit"])) as explorer:
            with ExplorerServer(("127.0.0.1", 0), explorer) as server:
                thread = Thread(target=server.serve_forever)
                thread.start()
                try:
                    cases: tuple[
                        tuple[str, str, JsonObject, int, list[str], list[JsonObject]],
                        ...,
                    ] = (
                        (
                            "rules.catala_en",
                            "PermitReview",
                            {"age": 20},
                            400,
                            ["fee"],
                            [],
                        ),
                        (
                            "rules.catala_en",
                            "PermitReview",
                            {"age": "bad", "fee": 25},
                            422,
                            ["age"],
                            [],
                        ),
                        (
                            "input_types.catala_en",
                            "RuleFailure",
                            {"count": 0},
                            422,
                            [],
                            [
                                {
                                    "file": "input_types.catala_en",
                                    "line": next(
                                        number
                                        for number, line in enumerate(
                                            (
                                                PROJECT
                                                / "examples/permit/input_types.catala_en"
                                            )
                                            .read_text()
                                            .splitlines(),
                                            1,
                                        )
                                        if "assertion count > 0" in line
                                    ),
                                }
                            ],
                        ),
                    )
                    for file, scope, facts, status, inputs, sources in cases:
                        with self.subTest(scope=scope, status=status):
                            query = urlencode({"file": file, "scope": scope})
                            with closing(
                                HTTPConnection(
                                    "127.0.0.1", server.server_port, timeout=30
                                )
                            ) as connection:
                                connection.request(
                                    "POST",
                                    f"/api/scope/local-1?{query}",
                                    json.dumps(facts),
                                    {"Content-Type": "application/json"},
                                )
                                response = connection.getresponse()
                                self.assertEqual(response.status, status)
                                payload = json.loads(response.read())
                            self.assertTrue(payload["error"])
                            self.assertEqual(payload.get("inputs", []), inputs)
                            self.assertEqual(payload.get("sources", []), sources)
                finally:
                    server.shutdown()
                    thread.join()
