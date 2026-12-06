import json
import os
import select
import subprocess
import sys
import shutil
import unittest
from http import HTTPStatus
from http.client import HTTPConnection
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from typing import ClassVar
from urllib.parse import urlencode

from explorer.engine import PROJECT, Explorer
from explorer.server import MAX_REQUEST, ExplorerServer


def json_object(value: object) -> dict[str, object]:
    if not isinstance(value, dict):
        raise AssertionError(f"Expected a JSON object, got {value!r}")
    return value


class ServerTests(unittest.TestCase):
    server: ClassVar[ExplorerServer]

    @classmethod
    def setUpClass(cls) -> None:
        temporary = TemporaryDirectory()
        cls.addClassCleanup(temporary.cleanup)
        root = Path(temporary.name)
        permit = PROJECT / "examples/permit"
        bare = root / "bare"
        bare.mkdir()
        shutil.copyfile(permit / "rules.catala_en", bare / "rules.catala_en")
        (bare / "unrelated-name.catala_en.md").write_text(
            "# Markers in prose\n#[test]\ndeclaration scope IgnoreMe:\n\n"
            "```catala\n#[test]\n# Excluded from the scenario browser.\n"
            "declaration scope LocalExample:\n  output result condition\n\n"
            "scope LocalExample:\n  definition result equals true\n"
            "declaration scope LocalUse:\n  output result condition\n\n"
            "scope LocalUse:\n  definition result equals true\n```\n",
            encoding="utf-8",
        )
        (bare / "unrelated-name.tests.catala_en.md").touch()
        (bare / "named-by-the-corpus.json").write_text(
            json.dumps(
                {
                    "spaces": [
                        {
                            "id": "permit",
                            "stages": [
                                {
                                    "id": "review",
                                    "scope": "PermitReview",
                                    "file": "rules.catala_en",
                                },
                            ],
                        }
                    ]
                }
            ),
            encoding="utf-8",
        )
        explorer = Explorer(corpora=[bare, permit], packs=[permit / "pack.json"])
        cls.addClassCleanup(explorer.close)
        cls.server = ExplorerServer(("127.0.0.1", 0), explorer)
        cls.addClassCleanup(cls.server.server_close)
        thread = Thread(target=cls.server.serve_forever)
        thread.start()
        cls.addClassCleanup(thread.join)
        cls.addClassCleanup(cls.server.shutdown)

    def request(
        self,
        method: str,
        target: str,
        body: str | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, str], bytes]:
        connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            connection.request(method, target, body=body, headers=headers or {})
            response = connection.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            connection.close()

    def request_json(
        self,
        method: str,
        target: str,
        *,
        body: str | None = None,
        status: HTTPStatus = HTTPStatus.OK,
    ) -> dict[str, object]:
        headers = {"Content-Type": "application/json"} if body is not None else None
        actual, response_headers, content = self.request(method, target, body, headers)
        self.assertEqual(actual, status, content)
        self.assertEqual(
            response_headers["Content-Type"], "application/json; charset=utf-8"
        )
        return json_object(json.loads(content))

    def test_api_headers_and_frontend_boundary(self) -> None:
        status, headers, body = self.request("GET", "/api/demos")
        self.assertEqual(status, HTTPStatus.OK)
        self.assertEqual(headers["Content-Type"], "application/json; charset=utf-8")
        self.assertEqual(int(headers["Content-Length"]), len(body))
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
        self.assertIn("connect-src 'self'", headers["Content-Security-Policy"])
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        for path in ("/", "/app.js", "/patternfly/patternfly.min.css", "/favicon.ico"):
            with self.subTest(path=path):
                self.assertEqual(self.request("GET", path)[0], HTTPStatus.NOT_FOUND)

    def test_outline_indexes_ports_and_skips_test_scopes(self) -> None:
        outline = self.request_json("GET", "/api/outline/local-1")
        self.assertEqual(
            outline["files"], ["rules.catala_en", "unrelated-name.catala_en.md"]
        )
        self.assertEqual(
            outline["scopes"],
            [
                {
                    "file": "rules.catala_en",
                    "scope": "PermitReview",
                    "line": 9,
                    "inputs": ["age", "fee"],
                    "outputs": ["eligible", "amount_due"],
                },
                {
                    "file": "rules.catala_en",
                    "scope": "PermitPipeline",
                    "line": 26,
                    "inputs": ["age", "fee"],
                    "outputs": ["eligible", "amount_due"],
                },
                {
                    "file": "unrelated-name.catala_en.md",
                    "scope": "LocalUse",
                    "line": 13,
                    "inputs": [],
                    "outputs": ["result"],
                },
            ],
        )

    def test_discovers_and_replays_bare_corpus(self) -> None:
        catalogs = self.request_json("GET", "/api/demos")
        self.assertEqual(
            json_object(catalogs["local-1"])["files"],
            [
                "rules.catala_en",
                "unrelated-name.catala_en.md",
                "unrelated-name.tests.catala_en.md",
            ],
        )
        dependencies = self.request_json(
            "GET", "/api/dependencies/local-1?file=rules.catala_en"
        )
        self.assertIn("PermitReview", json_object(dependencies["intra_scopes"]))

        query = urlencode({"file": "rules.catala_en", "scope": "PermitReview"})
        route = f"/api/scope/local-1?{query}"
        schema = self.request_json("GET", route)
        self.assertEqual(schema["scope"], "PermitReview")
        self.assertIn("input_schema", schema)
        self.assertIn("age", json.dumps(schema["fields"]))
        self.assertIn("fee", json.dumps(schema["fields"]))
        outcome = schema["outcome"]
        self.assertIsInstance(outcome, str)
        assert isinstance(outcome, str)

        observed = self.request_json(
            "POST", route, body=json.dumps({"age": 17, "fee": "25.00"})
        )
        node = json_object(json_object(observed["nodes"])[outcome])
        self.assertEqual((node["status"], node["value"]), ("closed", False))
        self.assertEqual(json_object(node["source"])["file"], "rules.catala_en")

    def test_scenarios_load_regular_scopes_on_demand(self) -> None:
        self.assertEqual(
            self.request_json("GET", "/api/scenarios/local-1"),
            {"files": ["rules.catala_en", "unrelated-name.catala_en.md"]},
        )
        self.assertEqual(
            self.request_json(
                "GET", "/api/scenarios/local-1?file=unrelated-name.catala_en.md"
            ),
            {"scopes": ["LocalUse"]},
        )
        self.request_json(
            "GET",
            "/api/scenarios/local-1?file=unrelated-name.tests.catala_en.md",
            status=HTTPStatus.UNPROCESSABLE_ENTITY,
        )
        query = urlencode({"file": "unrelated-name.catala_en.md", "scope": "LocalUse"})
        observed = self.request_json("POST", f"/api/scope/local-1?{query}", body="{}")
        self.assertEqual(
            json_object(json_object(observed["calls"])["outputs"]), {"result": True}
        )

    def test_manifest_replay_and_workflow(self) -> None:
        scenario = self.request_json("GET", "/api/scenario/local-2")
        self.assertIn("input_schema", scenario)
        self.assertEqual(scenario["outputs"], ["amount_due"])
        result = self.request_json(
            "POST", "/api/evaluate/local-2", body=json.dumps({"age": 20, "fee": 25})
        )
        nodes = json_object(result["nodes"])
        self.assertEqual(json_object(nodes["amount_due"])["value"], "25.00")
        paths = self.request_json("GET", "/api/workflow/permit")["paths"]
        assert isinstance(paths, list)
        self.assertEqual([space["id"] for space in paths], ["application", "review"])
        cases = self.request_json("GET", "/api/examples/permit")["cases"]
        assert isinstance(cases, list)
        self.assertEqual(cases[0]["label"], "Adult applicant")
        catalog = self.request_json("GET", "/api/corpora")
        self.assertTrue(json_object(catalog["local-1"])["configured_workflows"])
        self.assertTrue(json_object(catalog["permit"])["configured_workflows"])
        self.assertEqual(
            self.request_json("GET", "/api/workflow/local-1"),
            {
                "paths": [
                    {
                        "id": "permit",
                        "stages": [
                            {
                                "id": "review",
                                "scope": "PermitReview",
                                "file": "rules.catala_en",
                            },
                        ],
                    }
                ]
            },
        )
        self.assertEqual(
            self.request_json("GET", "/api/workflow/local-2"), {"paths": []}
        )

    def test_rejects_nonlocal_host_and_origin(self) -> None:
        target = "/api/demos"
        status, _, _ = self.request("GET", target, headers={"Host": "outside.invalid"})
        self.assertEqual(status, HTTPStatus.FORBIDDEN)
        status, _, _ = self.request(
            "POST",
            "/api/evaluate/local-2",
            "{}",
            {"Content-Type": "application/json", "Origin": "http://outside.invalid"},
        )
        self.assertEqual(status, HTTPStatus.FORBIDDEN)
        status, _, _ = self.request(
            "GET",
            target,
            headers={"Origin": f"http://127.0.0.1:{self.server.server_port}"},
        )
        self.assertEqual(status, HTTPStatus.OK)

    def test_unknown_routes_and_scope_selection_error(self) -> None:
        self.request_json("GET", "/api/unknown", status=HTTPStatus.NOT_FOUND)
        self.request_json(
            "POST", "/api/evaluate/unknown", body="{}", status=HTTPStatus.NOT_FOUND
        )
        error = self.request_json(
            "GET",
            "/api/scope/local-1?file=rules.catala_en&scope=Unknown",
            status=HTTPStatus.UNPROCESSABLE_ENTITY,
        )
        self.assertIn("Select a scope", str(error["error"]))

    def test_invalid_requests_and_catala_error(self) -> None:
        target = "/api/evaluate/local-2"
        status, _, _ = self.request("POST", target, "{}")
        self.assertEqual(status, HTTPStatus.UNSUPPORTED_MEDIA_TYPE)
        status, _, body = self.request(
            "POST",
            target,
            "{}",
            {"Content-Type": "application/json", "Content-Length": "bad"},
        )
        self.assertEqual(status, HTTPStatus.BAD_REQUEST)
        self.assertIn(b"Invalid request size", body)
        error = self.request_json(
            "POST", target, body=" " * (MAX_REQUEST + 1), status=HTTPStatus.BAD_REQUEST
        )
        self.assertEqual(error["error"], "Invalid request size.")
        self.request_json("POST", target, body="{", status=HTTPStatus.BAD_REQUEST)
        self.request_json("POST", target, body="{}", status=HTTPStatus.BAD_REQUEST)

        route = "/api/scope/local-1?file=rules.catala_en&scope=PermitReview"
        error = self.request_json(
            "POST",
            route,
            body=json.dumps({"age": "not an integer", "fee": "25.00"}),
            status=HTTPStatus.UNPROCESSABLE_ENTITY,
        )
        self.assertTrue(error["error"])


@unittest.skipUnless(os.name == "posix", "The integration test signals a subprocess")
class ServerCliTests(unittest.TestCase):
    def test_cli_serves_and_shuts_down_on_terminate(self) -> None:
        self.exercise_cli(frontend=False)

    def test_frontend_serves_assets_and_proxies_api(self) -> None:
        self.exercise_cli(frontend=True)

    def exercise_cli(self, *, frontend: bool) -> None:
        args = [sys.executable, "-P", "-m", "explorer.server", "--port", "0"]
        if frontend:
            args.append("--frontend")
        with (
            TemporaryDirectory() as working_dir,
            subprocess.Popen(
                args,
                cwd=working_dir,
                env={**os.environ, "PYTHONPATH": str(PROJECT)},
                stdout=subprocess.PIPE,
                text=True,
            ) as process,
        ):
            try:
                assert process.stdout is not None
                ready, _, _ = select.select([process.stdout], [], [], 10)
                self.assertTrue(ready, "CLI did not advertise its listening address")
                address = process.stdout.readline()
                label = "frontend" if frontend else "API"
                self.assertIn(f"Catala Explorer {label} at http://127.0.0.1:", address)
                port = int(address.rsplit(":", 1)[-1])
                connection = HTTPConnection("127.0.0.1", port, timeout=5)
                try:
                    connection.request("GET", "/api/demos")
                    response = connection.getresponse()
                    self.assertEqual(response.status, HTTPStatus.OK)
                    self.assertIn(b"US Tax Code", response.read())
                    if frontend:
                        connection.request("GET", "/patternfly/patternfly.min.css")
                        response = connection.getresponse()
                        self.assertEqual(response.status, HTTPStatus.OK)
                        self.assertIn(b"pf-v6-c-masthead", response.read())
                        connection.request(
                            "GET",
                            "/api/demos",
                            headers={"Origin": "http://other.invalid"},
                        )
                        response = connection.getresponse()
                        self.assertEqual(response.status, HTTPStatus.FORBIDDEN)
                        response.read()
                finally:
                    connection.close()
            finally:
                process.terminate()
                self.assertEqual(process.wait(timeout=10), 0)
