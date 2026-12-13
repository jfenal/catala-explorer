"""Compiler-driven rule inspection and local source comparison."""

from http.client import HTTPConnection
from pathlib import Path
import json
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from urllib.parse import urlencode

from explorer.engine import Explorer, InputError, PROJECT, ReplayError
from explorer.server import ExplorerServer


class CompilerViewTests(unittest.TestCase):
    def open(self, *corpora: Path) -> Explorer:
        explorer = Explorer(corpora=corpora)
        self.addCleanup(explorer.close)
        return explorer

    def test_exceptions_include_compiler_guard_and_source(self) -> None:
        explorer = self.open()
        file = "us_tax_code/section_121.catala_en"
        result = explorer.exceptions("us", file, "Section121TwoPersons", "gain_cap")
        base = result["trees"][0]
        self.assertIn("definition gain_cap", base["rules"][0]["source"]["text"])
        exception = base["exceptions"][0]["rules"][0]
        self.assertEqual(exception["condition_text"], "section_121_b_2_A_condition")
        self.assertEqual(exception["condition_source"]["file"], file)
        self.assertIn("Special rules for joint returns", exception["source"]["heading"])
        with self.assertRaises(InputError):
            explorer.exceptions("us", file, "Section121TwoPersons", "not_a_rule")
        with self.assertRaises(ReplayError):
            explorer.source("us", "../README.md", 1)
        self.assertEqual(
            explorer.source("us", str(explorer._root("us") / file), 309)["file"], file
        )
        with self.assertRaises(InputError):
            explorer.source("us", file, 100000)
        french = explorer.exceptions(
            "fr",
            "impot_revenu/impot_revenu.catala_fr",
            "TraitementsSalairesFoyerFiscal",
            "revenu_brut_global",
        )
        self.assertIn("Article 13", french["trees"][0]["rules"][0]["source"]["heading"])

    def test_map_and_scope_comparison_across_local_sources(self) -> None:
        original = (PROJECT / "examples/permit/rules.catala_en").read_text(
            encoding="utf-8"
        )
        with TemporaryDirectory() as temporary:
            before = Path(temporary) / "before"
            after = Path(temporary) / "after"
            before.mkdir()
            after.mkdir()
            for root, content in (
                (before, original),
                (after, original.replace("if eligible then fee else $0", "fee")),
            ):
                (root / "rules.catala_en").write_text(content, encoding="utf-8")
            explorer = self.open(before, after)
            map_ = explorer.dependency_map("local-1", "rules.catala_en")
            self.assertEqual(
                map_["source_groups"],
                [
                    {"directory": ".", "files": ["rules.catala_en"]},
                ],
            )
            self.assertEqual(
                map_["units"][0]["scopes"], ["PermitPipeline", "PermitReview"]
            )
            self.assertIn(
                {"source": "PermitReview", "target": "PermitPipeline"},
                map_["dependencies"],
            )
            result = explorer.compare_dependencies(
                "local-1",
                "rules.catala_en",
                "local-2",
                "rules.catala_en",
                "PermitReview",
            )
            self.assertEqual(
                result["variables"]["removed_dependencies"],
                [
                    {"source": "eligible", "target": "amount_due"},
                ],
            )
            self.assertFalse(result["variables"]["added_dependencies"])
            self.assertTrue(result["before"]["compiler_version"])
            replay = explorer.replay_scope(
                "local-2", "rules.catala_en", "PermitReview", {"age": 17, "fee": 35}
            )
            self.assertEqual(replay["provenance"]["file"], "rules.catala_en")
            self.assertEqual(replay["calls"]["outputs"]["amount_due"], "35.00")
            (after / "rules.catala_en").write_text(original, encoding="utf-8")
            refreshed = explorer.compare_dependencies(
                "local-1",
                "rules.catala_en",
                "local-2",
                "rules.catala_en",
                "PermitReview",
            )
            self.assertFalse(refreshed["variables"]["removed_dependencies"])

    def test_french_exception_candidates_exclude_inputs_and_graph_assertion(
        self,
    ) -> None:
        explorer = self.open()
        file = "impot_revenu/impot_revenu.catala_fr"
        scope = "TraitementsSalairesDéclarant"
        signature = explorer.discover("fr", file, scope)
        candidates = set(signature["rule_variables"])
        self.assertIn("abattement_pensions_retraites_rentes", candidates)
        self.assertFalse({"revenus", "année_revenus", "assert"} & candidates)
        for variable in ("revenus", "assert"):
            result = explorer.exceptions("fr", file, scope, variable)
            self.assertEqual(result["trees"], [])
            self.assertTrue(result["reason"])
        actual = explorer.exceptions(
            "fr", file, scope, "abattement_pensions_retraites_rentes"
        )
        self.assertTrue(actual["trees"])

    def test_api_serves_local_compiler_views_and_restricts_source_paths(self) -> None:
        explorer = self.open(PROJECT / "examples/permit")
        query = {"file": "rules.catala_en", "scope": "PermitReview"}
        with ExplorerServer(("127.0.0.1", 0), explorer) as server:
            thread = Thread(target=server.serve_forever)
            thread.start()
            self.addCleanup(thread.join)
            try:
                for kind, parameters, status, field in (
                    ("source", {"file": query["file"], "line": 16}, 200, "text"),
                    ("source", {"file": "../../README.md", "line": 1}, 422, "error"),
                    ("exceptions", {**query, "variable": "amount_due"}, 200, "trees"),
                    ("dependency-map", query, 200, "units"),
                    (
                        "compare",
                        {**query, "other": "local-1", "other_file": query["file"]},
                        200,
                        "variables",
                    ),
                ):
                    with self.subTest(kind=kind, status=status):
                        connection = HTTPConnection(
                            "127.0.0.1", server.server_port, timeout=10
                        )
                        try:
                            connection.request(
                                "GET", f"/api/{kind}/local-1?{urlencode(parameters)}"
                            )
                            response = connection.getresponse()
                            self.assertEqual(response.status, status)
                            self.assertIn(field, json.loads(response.read()))
                        finally:
                            connection.close()
            finally:
                server.shutdown()
