import json
import subprocess
import sys
import unittest
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

from explorer.engine import PROJECT, Explorer, InputError
from explorer.case_export import export_test_cases

PERMIT = PROJECT / "examples/permit"


class PackTests(unittest.TestCase):
    def test_discovers_workflows_and_replay_examples(self) -> None:
        with closing(Explorer(packs=[PERMIT / "pack.json"])) as explorer:
            self.assertEqual(explorer.demo("permit")["title"], "Permit workflows")
            paths = explorer.workflow("permit")["paths"]
            self.assertEqual(
                [space["id"] for space in paths], ["application", "review"]
            )
            self.assertEqual(
                [stage["scope"] for stage in paths[0]["stages"]],
                ["PermitReview", "PermitPipeline"],
            )
            cases = explorer.examples_catalog("permit", None)["cases"]
            self.assertEqual([case["label"] for case in cases], ["Adult applicant"])
            facts = explorer.examples_catalog("permit", cases[0]["id"])["facts"]
            result = explorer.replay_scope(
                "permit", cases[0]["file"], cases[0]["scope"], facts
            )
            self.assertEqual(result["calls"]["outputs"]["amount_due"], "25.00")

    def test_curated_scenario_with_external_manifest(self) -> None:
        with TemporaryDirectory() as temporary:
            pack = Path(temporary) / "pack.json"
            source = PERMIT / "catala-explorer.json"
            config = json.loads(source.read_text(encoding="utf-8"))
            config["defaults"] = {
                field["id"]: field["default"] for field in config["fields"]
            }
            config["projection"] = {"bindings": {}, "nodes": {}}
            scenario = pack.with_name("scenario.json")
            scenario.write_text(json.dumps(config), encoding="utf-8")
            pack.write_text(
                json.dumps(
                    {
                        "version": 1,
                        "id": "permit",
                        "root": str(PERMIT),
                        "scenario": {
                            "config": scenario.name,
                            "entry": "rules.catala_en",
                            "fixture": str(PERMIT / "scenario.catala_en"),
                            "scope": "Scenario",
                        },
                    }
                ),
                encoding="utf-8",
            )
            with closing(Explorer(packs=[pack])) as explorer:
                facts = explorer.scenario("permit")["defaults"]
                result = explorer.evaluate("permit", facts)
                self.assertEqual(result["calls"]["outputs"]["amount_due"], "25.00")

    def test_exporter_runs_annotated_scopes_from_pack(self) -> None:
        file = "tests/review.catala_en"
        scope = "PermitReview"
        command = [
            sys.executable,
            "-m",
            "explorer.case_export",
            "--pack",
            str(PERMIT / "pack.json"),
            "--catalog",
            "permit",
            "--scope",
            scope,
            file,
        ]
        run = subprocess.run(
            command, cwd=PROJECT, capture_output=True, text=True, check=True
        )
        self.assertEqual(
            json.loads(run.stdout),
            [
                {
                    "label": "TestPermitReview",
                    "source": f"{file}#TestPermitReview",
                    "facts": {"age": "20", "fee": "25.00"},
                }
            ],
        )
        with closing(Explorer(packs=[PERMIT / "pack.json"])) as explorer:
            with self.assertRaisesRegex(InputError, "not marked"):
                export_test_cases(explorer, "permit", file, scope, ["Unknown"])
            with self.assertRaisesRegex(InputError, "did not call"):
                export_test_cases(
                    explorer, "permit", file, "Uncalled", ["TestPermitReview"]
                )
            with self.assertRaisesRegex(InputError, "No annotated tests"):
                export_test_cases(explorer, "permit", "rules.catala_en", scope)

    def test_plain_directory_without_pack(self) -> None:
        with closing(Explorer(corpora=[PERMIT])) as explorer:
            self.assertIn("rules.catala_en", explorer.demo("local-1")["files"])
            self.assertEqual(explorer.workflow("local-1"), {"paths": []})

    def test_invalid_pack_metadata_has_manifest_context(self) -> None:
        with TemporaryDirectory() as temporary:
            pack = Path(temporary) / "pack.json"
            workflow = pack.with_name("workflow.json")
            workflow.write_text(
                json.dumps(
                    {
                        "spaces": [
                            {
                                "id": "space",
                                "stages": [
                                    {
                                        "id": "check",
                                        "file": "../unknown.catala_en",
                                        "scope": "Check",
                                    }
                                ],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            valid: dict[str, object] = {
                "version": 1,
                "id": "permit",
                "root": str(PERMIT),
            }
            for override, message in (
                ({"version": True}, "version"),
                ({"id": "../permit"}, "id"),
                ({"root": "unknown"}, "corpus"),
                ({"sources": "../"}, "sources"),
                ({"replays": ["missing"]}, "replays"),
                ({"workflows": [workflow.name]}, "unknown.catala_en"),
                ({"scenario": {"entry": "missing.catala_en"}}, "scenario"),
            ):
                with self.subTest(override=override):
                    pack.write_text(json.dumps({**valid, **override}), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, "pack.json.*" + message):
                        Explorer(packs=[pack])
            pack.write_text(json.dumps(valid), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Duplicate.*permit"):
                Explorer(packs=[pack, pack])
