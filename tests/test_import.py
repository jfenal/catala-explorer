import json
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from explorer.engine import Explorer, InputError, PROJECT, ReplayError


class ImportTests(unittest.TestCase):
    def open(self, root: Path) -> Explorer:
        explorer = Explorer(corpora=[root])
        self.addCleanup(explorer.close)
        return explorer

    def test_manifest_supports_live_replay_without_python_adapter(self) -> None:
        explorer = self.open(PROJECT / "examples/permit")
        demo = explorer.demo("local-1")
        self.assertEqual(
            demo["files"],
            ["input_types.catala_en", "rules.catala_en", "tests/review.catala_en"],
        )
        self.assertEqual(
            explorer.outline("local-1")["files"],
            ["input_types.catala_en", "rules.catala_en"],
        )
        baseline = explorer.evaluate("local-1", demo["defaults"])
        edit = explorer.evaluate("local-1", {**demo["defaults"], "age": 17})
        self.assertEqual(baseline["nodes"]["eligible"]["status"], "open")
        self.assertEqual(edit["nodes"]["eligible"]["status"], "closed")
        self.assertEqual(edit["nodes"]["eligible"]["inputs"], {"age": "17"})
        self.assertEqual(baseline["nodes"]["amount_due"]["value"], "25.00")
        self.assertEqual(edit["nodes"]["amount_due"]["value"], "0.00")
        self.assertEqual(edit["nodes"]["eligible"]["source"]["file"], "rules.catala_en")
        with self.assertRaises(InputError):
            explorer.evaluate("local-1", {"age": "17", "fee": 25})

    def test_scenario_reads_new_inputs_and_outputs_from_catala(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary) / "permit"
            shutil.copytree(PROJECT / "examples/permit", root)
            fixture = root / "scenario.catala_en"
            source = (
                fixture.read_text(encoding="utf-8")
                .replace(
                    "  input age",
                    "  input preview condition\n  output previewed condition\n  input age",
                )
                .replace(
                    "  definition review.age",
                    "  definition previewed equals preview\n  definition review.age",
                )
            )
            fixture.write_text(source, encoding="utf-8")
            explorer = self.open(root)
            signature = explorer.scenario("local-1")
            fields = {field["id"]: field for field in signature["fields"]}
            self.assertEqual(set(fields), {"age", "fee", "preview"})
            self.assertEqual(fields["age"]["label"], "Applicant age")
            self.assertEqual(fields["preview"]["type"], "json")
            self.assertTrue(fields["preview"]["required"])
            self.assertEqual(set(signature["outputs"]), {"amount_due", "previewed"})
            with self.assertRaises(InputError):
                explorer.evaluate("local-1", signature["defaults"])
            result = explorer.evaluate(
                "local-1", {**signature["defaults"], "preview": True}
            )
            self.assertTrue(result["calls"]["outputs"]["previewed"])

    def test_legacy_manifest_can_still_replay_template_fields(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary) / "permit"
            shutil.copytree(PROJECT / "examples/permit", root)
            manifest = root / "catala-explorer.json"
            config = json.loads(manifest.read_text(encoding="utf-8"))
            fixture = root / config["fixture"]
            source = fixture.read_text(encoding="utf-8")
            fixture.unlink()
            config["fixture"] += ".in"
            (root / config["fixture"]).write_text(
                source.replace(
                    "  input age content integer\n  input fee content money\n", ""
                )
                .replace("review.age equals age", "review.age equals @age@")
                .replace("review.fee equals fee", "review.fee equals $@fee@"),
                encoding="utf-8",
            )
            manifest.write_text(json.dumps(config), encoding="utf-8")
            explorer = self.open(root)
            signature = explorer.scenario("local-1")
            result = explorer.evaluate("local-1", signature["defaults"])
            self.assertEqual(result["calls"]["outputs"]["amount_due"], "25.00")

    def test_bare_corpus_discovers_and_replays_scope_inputs(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            rules = PROJECT / "examples/permit/rules.catala_en"
            source = rules.read_text(encoding="utf-8")
            source = source.replace("age", "applicant_years").replace(
                "amount_due", "balance_payable"
            )
            (root / "rules.catala_en").write_text(source, encoding="utf-8")
            explorer = self.open(root)
            simulation = explorer.discover("local-1", "rules.catala_en", "PermitReview")
            fields = {field["id"]: field for field in simulation["fields"]}
            self.assertEqual(set(fields), {"applicant_years", "fee"})
            self.assertEqual(
                set(simulation["outputs"]), {"eligible", "balance_payable"}
            )
            self.assertTrue(fields["fee"]["required"])
            nodes = {node["title"]: node["id"] for node in simulation["nodes"]}
            self.assertTrue(
                any(
                    edge["source"] == nodes["applicant_years"]
                    and edge["target"] == nodes["eligible"]
                    for edge in simulation["edges"]
                )
            )
            before = explorer.replay_scope(
                "local-1",
                "rules.catala_en",
                "PermitReview",
                {"applicant_years": 20, "fee": "25.00"},
            )
            after = explorer.replay_scope(
                "local-1",
                "rules.catala_en",
                "PermitReview",
                {"applicant_years": 17, "fee": "25.00"},
            )
            self.assertEqual(before["nodes"][nodes["eligible"]]["status"], "open")
            self.assertEqual(after["nodes"][nodes["eligible"]]["status"], "closed")
            self.assertEqual(after["nodes"][nodes["balance_payable"]]["value"], "0.00")
            self.assertEqual(
                after["nodes"][nodes["eligible"]]["source"]["file"], "rules.catala_en"
            )
            with self.assertRaises(InputError):
                explorer.replay_scope(
                    "local-1",
                    "rules.catala_en",
                    "PermitReview",
                    {"applicant_years": 17},
                )

    def test_scope_sequence_keeps_repeat_calls_and_handoff_values(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            rules = PROJECT / "examples/permit/rules.catala_en"
            (root / "rules.catala_en").write_bytes(rules.read_bytes())
            explorer = self.open(root)
            result = explorer.replay_scope(
                "local-1",
                "rules.catala_en",
                "PermitPipeline",
                {"age": 17, "fee": "25.00"},
            )
            root_call = result["calls"]
            self.assertEqual(root_call["scope"], "PermitPipeline")
            first, final = root_call["children"]
            self.assertEqual(
                [first["binding"], final["binding"]], ["initial", "final_review"]
            )
            self.assertEqual(
                [first["scope"], final["scope"]], ["PermitReview", "PermitReview"]
            )
            self.assertEqual(first["inputs"]["fee"], "25.00")
            self.assertEqual(first["outputs"]["amount_due"], "0.00")
            self.assertEqual(final["inputs"]["fee"], first["outputs"]["amount_due"])
            self.assertEqual(final["outputs"]["amount_due"], "0.00")
            self.assertEqual(final["source"]["file"], "rules.catala_en")

    def test_whole_program_graph_connects_imported_scope_to_caller(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            rules = PROJECT / "examples/permit/rules.catala_en"
            (root / "rules.catala_en").write_bytes(rules.read_bytes())
            (root / "caller.catala_en").write_text(
                "> Using Rules\n\n```catala\ndeclaration scope Caller:\n"
                "  pipeline scope Rules.PermitPipeline\n"
                "  output eligible condition\n\nscope Caller:\n"
                "  definition pipeline.age equals 17\n"
                "  definition pipeline.fee equals $25\n"
                "  definition eligible equals pipeline.eligible\n```\n",
                encoding="utf-8",
            )
            explorer = self.open(root)
            graph = explorer.dependencies(
                "local-1", "caller.catala_en", whole_program=True
            )["inter_scopes"]
            edges = {
                (graph["nodes"][str(edge["from"])], graph["nodes"][str(edge["to"])])
                for edge in graph["edges"]
            }
            self.assertIn(("Rules.PermitPipeline", "Caller"), edges)

    def test_bare_directory_discovers_french_and_english_files(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "nested").mkdir()
            (root / "nested/règles.catala_fr.md").write_text(
                "```catala\ndéclaration champ d'application Démonstration:\n"
                "  résultat montant contenu entier\n\n"
                "champ d'application Démonstration:\n  définition montant égal à 1\n```\n",
                encoding="utf-8",
            )
            (root / "_build").mkdir()
            (root / "_build/ignored.catala_en").touch()
            explorer = self.open(root)
            self.assertEqual(
                explorer.demo("local-1")["files"], ["nested/règles.catala_fr.md"]
            )
            graph = explorer.dependencies("local-1", "nested/règles.catala_fr.md")
            self.assertIn("Démonstration", graph["intra_scopes"])
            simulation = explorer.discover(
                "local-1", "nested/règles.catala_fr.md", "Démonstration"
            )
            observed = explorer.replay_scope(
                "local-1", "nested/règles.catala_fr.md", "Démonstration", {}
            )
            self.assertEqual(simulation["fields"], [])
            self.assertEqual(observed["nodes"][simulation["outcome"]]["value"], "1")
            with self.assertRaises(ReplayError):
                explorer.dependencies("local-1", "../somewhere.catala_en")


if __name__ == "__main__":
    unittest.main()
