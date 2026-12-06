import json
import shutil
import unittest
from collections.abc import Callable
from pathlib import Path
from tempfile import TemporaryDirectory

from explorer.corpus import Corpus
from explorer.engine import PROJECT, Explorer, InputError, validate
from explorer.json_types import JsonObject


def field(config: JsonObject, **changes: object) -> None:
    config["fields"][0].update(changes)


def node(config: JsonObject, index: int, **changes: object) -> None:
    config["nodes"][index].update(changes)


def edge(config: JsonObject, **changes: object) -> None:
    config["edges"][0].update(changes)


class CorpusValidationTests(unittest.TestCase):
    def test_bad_manifests_identify_the_invalid_setting(self) -> None:
        cases: tuple[tuple[str, Callable[[JsonObject], None]], ...] = (
            ("entry must name", lambda cfg: cfg.update(entry="missing.catala_en")),
            (
                "fixture must name",
                lambda cfg: cfg.update(fixture="../outside.catala_en.in"),
            ),
            ("separate scenario", lambda cfg: cfg.update(fixture=cfg["entry"])),
            ("scope must be", lambda cfg: cfg.update(scope="bad scope")),
            ("must be text", lambda cfg: cfg.update(title=42)),
            ("Invalid or duplicate field", lambda cfg: field(cfg, id="bad field")),
            ("outside its limits", lambda cfg: field(cfg, default=121)),
            (
                "Provide safe Catala choices",
                lambda cfg: field(
                    cfg,
                    type="choice",
                    default="Bad",
                    options=[{"value": "bad value"}],
                ),
            ),
            (
                "must be a boolean",
                lambda cfg: field(cfg, type="boolean", default="true"),
            ),
            ("Invalid or duplicate node", lambda cfg: node(cfg, 1, id="age")),
            ("unused grid position", lambda cfg: node(cfg, 1, column=0, row=0)),
            ("unknown input field", lambda cfg: node(cfg, 0, field="unknown")),
            ("same ID as its field", lambda cfg: node(cfg, 0, field="fee")),
            ("Trace paths must", lambda cfg: node(cfg, 2, trace=[])),
            ("unknown status", lambda cfg: node(cfg, 2, states={"true": "guessed"})),
            (
                "positive line number",
                lambda cfg: node(cfg, 2, source={"file": "rules.catala_en", "line": 0}),
            ),
            ("outcome must refer", lambda cfg: cfg.update(outcome="unknown")),
            ("each editable field", lambda cfg: cfg["nodes"].pop(0)),
            ("unknown node", lambda cfg: edge(cfg, target="unknown")),
            (
                "target a later column",
                lambda cfg: edge(cfg, source="eligible", target="age"),
            ),
            ("unknown condition node", lambda cfg: edge(cfg, when="unknown")),
        )
        with TemporaryDirectory() as temporary:
            corpus = Path(temporary) / "permit"
            shutil.copytree(PROJECT / "examples/permit", corpus)
            manifest = corpus / "catala-explorer.json"
            original = manifest.read_text(encoding="utf-8")
            for message, mutate in cases:
                with self.subTest(message=message):
                    config = json.loads(original)
                    mutate(config)
                    manifest.write_text(json.dumps(config), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, "(?i)" + message):
                        Corpus.open(corpus)

    def test_corpus_directory_must_contain_catala_files(self) -> None:
        with TemporaryDirectory() as temporary:
            directory = Path(temporary)
            with self.assertRaisesRegex(ValueError, "is not a corpus directory"):
                Corpus.open(directory / "missing")
            with self.assertRaisesRegex(ValueError, "No Catala source files"):
                Corpus.open(directory)

    def test_typed_scenario_choices_and_boolean_values(self) -> None:
        demo: JsonObject = {
            "defaults": {"selection": "Example.First", "confirmed": True},
            "fields": [
                {
                    "id": "selection",
                    "label": "Selection",
                    "type": "choice",
                    "options": [{"value": "Example.First"}],
                },
                {"id": "confirmed", "label": "Confirmed", "type": "boolean"},
            ],
        }
        self.assertEqual(validate(demo, demo["defaults"]), demo["defaults"])
        with self.assertRaisesRegex(InputError, "listed choices"):
            validate(demo, {"selection": "Other", "confirmed": True})
        with self.assertRaisesRegex(InputError, "yes or no"):
            validate(demo, {"selection": "Example.First", "confirmed": "true"})

    def test_missing_corpus_path_reports_the_override_flag(self) -> None:
        with TemporaryDirectory() as temporary:
            explorer = Explorer(examples=temporary)
            self.addCleanup(explorer.close)
            for name in ("us", "fr"):
                with (
                    self.subTest(corpus=name),
                    self.assertRaisesRegex(RuntimeError, "--examples"),
                ):
                    explorer.dependencies(name)
