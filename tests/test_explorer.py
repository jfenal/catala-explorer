import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from explorer.engine import Explorer, InputError, ReplayError
from explorer.json_types import JsonObject


class ExplorerTests(unittest.TestCase):
    explorer: Explorer

    @classmethod
    def setUpClass(cls) -> None:
        cls.explorer = Explorer()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.explorer.close()

    def compare(self, name: str, changed: JsonObject) -> JsonObject:
        demo = self.explorer.demo(name)
        return self.explorer.evaluate(name, {**demo["defaults"], **changed})

    def test_native_scope_survives_missing_curated_configuration(self) -> None:
        with (
            TemporaryDirectory() as temporary,
            patch("explorer.engine.SCENARIOS", Path(temporary), create=True),
        ):
            explorer = Explorer()
            self.addCleanup(explorer.close)
            catalog = explorer.demo("us")
            self.assertNotIn("nodes", catalog)
            source = "us_tax_code/section_121.catala_en"
            self.assertIn(source, catalog["files"])
            self.assertIn("PeriodMerge", explorer.scenarios("us", source)["scopes"])
            with self.assertRaisesRegex(InputError, "no guided scenario"):
                explorer.scenario("us")
            result = explorer.replay_scope("us", source, "PeriodMerge", {})
            self.assertEqual(result["calls"]["outputs"]["output_periods"], [])

    def test_us_fallback_replays_two_distinct_calls(self) -> None:
        baseline = self.compare("us", {})
        changed = self.compare("us", {"use_start": "2020-01-01"})
        self.assertEqual(baseline["nodes"]["fallback"]["status"], "closed")
        self.assertEqual(changed["nodes"]["fallback"]["status"], "open")
        self.assertEqual(baseline["nodes"]["exclusion"]["value"], "500000.00")
        self.assertEqual(changed["nodes"]["exclusion"]["value"], "0.00")
        self.assertEqual(changed["nodes"]["merge"]["value"], [])
        self.assertNotEqual(
            changed["nodes"]["first"]["source"], changed["nodes"]["second"]["source"]
        )
        self.assertEqual(self.compare("us", {})["nodes"], baseline["nodes"])

    def test_french_household_income_and_cap(self) -> None:
        baseline = self.compare("fr", {})
        lower = self.compare("fr", {"pension_one": 10000, "pension_two": 10000})
        self.assertEqual(baseline["nodes"]["cap"]["status"], "open")
        self.assertEqual(baseline["nodes"]["income"]["value"], "107877.00")
        self.assertEqual(lower["nodes"]["cap"]["status"], "closed")
        self.assertEqual(lower["nodes"]["income"]["value"], "18000.00")

    def test_invalid_facts_are_rejected_before_rendering_catala(self) -> None:
        for changed in (
            {"gain": True},
            {"gain": "$600,000"},
            {"use_start": "2020-02-31"},
            {"use_start": "2022-01-01"},
            {"other": 1},
        ):
            with self.subTest(changed=changed), self.assertRaises(InputError):
                self.compare("us", changed)

    def test_examples_are_discovered_after_start_and_match_their_corpus(self) -> None:
        with (
            TemporaryDirectory() as temporary,
            patch("explorer.engine.CORPUS_PRESETS", Path("unused-presets.json")),
        ):
            root = Path(temporary)
            (root / "rules.catala_en").write_text("", encoding="utf-8")
            explorer = Explorer(corpora=[root])
            self.addCleanup(explorer.close)
            self.assertEqual(list(explorer.demos), ["local-1"])
            self.assertEqual(explorer.examples_catalog("local-1", None), {"cases": []})
            folder = root / "examples" / "new"
            folder.mkdir(parents=True)
            path = folder / "arbitrary-name.json"
            (folder / "unrelated.json").write_text("[]", encoding="utf-8")
            facts = {"amount": 8}
            path.write_text(
                json.dumps(
                    {
                        "file": "rules.catala_en",
                        "scope": "ArbitraryScope",
                        "cases": [{"label": "New example", "facts": facts}],
                    }
                ),
                encoding="utf-8",
            )
            (case,) = explorer.examples_catalog("local-1", None)["cases"]
            self.assertEqual(case["label"], "New example")
            self.assertEqual(case["scope"], "ArbitraryScope")
            self.assertNotIn("facts", case)
            self.assertEqual(
                explorer.examples_catalog("local-1", case["id"])["facts"], facts
            )
            with self.assertRaises(InputError):
                explorer.examples_catalog("local-1", "unknown-case")
            path.unlink()
            self.assertEqual(explorer.examples_catalog("local-1", None), {"cases": []})

    def test_native_graph_contains_dependency_between_passes(self) -> None:
        graph = self.explorer.dependencies("us")["intra_scopes"]["Section121TwoPasses"]
        nodes = graph["nodes"]
        self.assertTrue(
            any(
                nodes[str(edge["from"])] == "first_pass"
                and nodes[str(edge["to"])] == "second_pass"
                for edge in graph["edges"]
            )
        )

    def test_us_tax_browses_and_discovers_scope_in_second_source(self) -> None:
        file = "us_tax_code/section_132.catala_en"
        self.assertIn(file, self.explorer.demo("us")["files"])
        io = self.explorer.discover("us", file, "QualifiedEmployeeDiscount")
        self.assertIn("customer_price", {field["id"] for field in io["fields"]})
        self.assertIn("qualified_employee_discount", io["outputs"])
        with self.assertRaises(ReplayError):
            self.explorer.dependencies("us", self.explorer.demo("fr")["entry"])

    def test_french_scope_accepts_discovered_inputs(self) -> None:
        file = self.explorer.demo("fr")["entry"]
        scope = "ProRataArrondiEuroBranchement"
        result = self.explorer.replay_scope(
            "fr",
            file,
            scope,
            {
                "montant_à_distribuer": "100.00",
                "base_prorata_1": "1.00",
                "base_prorata_2": "3.00",
            },
        )
        self.assertEqual(result["calls"]["outputs"]["valeur_proratisée_1"], "25.00")
        self.assertEqual(result["calls"]["outputs"]["valeur_proratisée_2"], "75.00")

    def test_french_included_file_uses_its_compilation_unit(self) -> None:
        file = "impot_revenu/cgi_revenus.catala_fr"
        module = self.explorer.demo("fr")["entry"]
        graph = self.explorer.dependencies("fr", file)
        self.assertEqual(graph["compiled_file"], module)
        self.assertIn("NombreDeParts", graph["intra_scopes"])
        self.assertEqual(
            self.explorer.discover("fr", file, "NombreDeParts")["compiled_file"], module
        )
        self.assertIn(
            "NombreDeParts",
            self.explorer.dependencies("fr", file, whole_program=True)["intra_scopes"],
        )


if __name__ == "__main__":
    unittest.main()
