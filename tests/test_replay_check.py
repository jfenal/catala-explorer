import json
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from explorer.engine import PROJECT
from explorer.json_types import JsonObject
from explorer.replay_check import compare_expectations, read_expectations


def example(expected: bool) -> JsonObject:
    return {
        "format": "catala-explorer-replay",
        "version": 2,
        "target": {
            "corpus": "local-1",
            "file": "rules.catala_en",
            "scope": "PermitReview",
            "guided": False,
        },
        "facts": {"age": 20, "fee": 25},
        "expectations": [{"path": ["eligible"], "value": expected}],
    }


class ReplayCheckTests(unittest.TestCase):
    def test_exact_paths_report_changed_nested_values_and_missing_outputs(self) -> None:
        expectations: list[JsonObject] = [
            {"path": ["result", "lines"], "value": [{"passed": True}, 3]},
            {"path": ["result", "count"], "value": 1},
            {"path": ["removed"], "value": None},
        ]
        outputs = {
            "result": {"lines": [{"passed": 1}], "count": 1.0, "status": "ignored"}
        }
        self.assertEqual(
            compare_expectations(expectations, outputs),
            [
                [("result", "lines", 0, "passed"), ("result", "lines", 1)],
                [],
                [("removed",)],
            ],
        )

    def test_rejects_bad_paths_and_duplicate_expectations(self) -> None:
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "case.replay.json"
            for entries, error in (
                ([{"path": ["result", True], "value": 3}], "valid output path"),
                ([{"path": ["result"]}], "path and value"),
                (
                    [{"path": ["result"], "value": v} for v in (1, 2)],
                    "same output path",
                ),
            ):
                with self.subTest(entries=entries):
                    path.write_text(
                        json.dumps({**example(True), "expectations": entries}),
                        encoding="utf-8",
                    )
                    with self.assertRaisesRegex(ValueError, error):
                        read_expectations(path)

    def test_cli_returns_success_for_matching_outputs_and_failure_for_changes(
        self,
    ) -> None:
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "case.replay.json"
            for expected, status, message in (
                (True, 0, "1 of 1 expectations passed."),
                (False, 1, "Changed output: eligible"),
            ):
                with self.subTest(expected=expected):
                    path.write_text(json.dumps(example(expected)), encoding="utf-8")
                    command = [
                        sys.executable,
                        "-m",
                        "explorer.replay_check",
                        str(path),
                        "--corpus",
                        str(PROJECT / "examples/permit"),
                    ]
                    checked = subprocess.run(
                        command,
                        cwd=PROJECT,
                        capture_output=True,
                        text=True,
                        timeout=60,
                        check=False,
                    )
                    self.assertEqual(checked.returncode, status, checked.stderr)
                    self.assertIn(message, checked.stdout)
            path.write_text(
                json.dumps({**example(True), "version": 1}), encoding="utf-8"
            )
            rejected = subprocess.run(
                command,
                cwd=PROJECT,
                capture_output=True,
                text=True,
                timeout=60,
                check=False,
            )
            self.assertEqual(rejected.returncode, 2)
            self.assertIn("version 2", rejected.stderr)
