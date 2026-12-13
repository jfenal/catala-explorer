"""Serve the local explorer on IPv4 loopback."""

import argparse
import json
import logging
import re
import signal
import subprocess
from contextlib import nullcontext
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from time import perf_counter
from types import FrameType
from typing import NoReturn
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

from .diagnostics import configure_logging, event, request_id
from .engine import Explorer, InputError, PROJECT, ReplayError
from .launcher import replace_servers

CSP = (
    "default-src 'self'; connect-src 'self'; base-uri 'none'; "
    "frame-ancestors 'none'; object-src 'none'"
)
MAX_REQUEST = 4096
REQUEST_ID = re.compile(r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}")


class ExplorerServer(ThreadingHTTPServer):
    daemon_threads = False

    def __init__(self, address: tuple[str, int], explorer: Explorer) -> None:
        super().__init__(address, Handler)
        self.explorer = explorer
        port = self.server_port
        self.allowed_hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}


class Handler(BaseHTTPRequestHandler):
    def handle_one_request(self) -> None:
        token = request_id.set(str(uuid4()))
        self.request_started = perf_counter()
        try:
            super().handle_one_request()
        finally:
            request_id.reset(token)

    def parse_request(self) -> bool:
        if not super().parse_request():
            return False
        header = self.headers.get("X-Request-ID", "")
        if REQUEST_ID.fullmatch(header):
            request_id.set(header)
        return True

    def log_request(self, code: int | str = "-", size: int | str = "-") -> None:
        path = getattr(self, "path", "").partition("?")[0]
        event(
            logging.WARNING if str(code).startswith(("4", "5")) else logging.INFO,
            "http.response",
            method=getattr(self, "command", None),
            path=path,
            status=code,
            duration_ms=round((perf_counter() - self.request_started) * 1000),
        )

    @property
    def explorer_server(self) -> ExplorerServer:
        server = self.server
        assert isinstance(server, ExplorerServer)
        return server

    def reply(
        self, body: bytes, content_type: str, status: HTTPStatus = HTTPStatus.OK
    ) -> None:
        self.send_response(status)
        if content_type.startswith("text/") or content_type == "application/json":
            content_type += "; charset=utf-8"
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Request-ID", request_id.get() or "")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def json(self, data: object, status: HTTPStatus = HTTPStatus.OK) -> None:
        self.reply(
            json.dumps(data, ensure_ascii=False).encode(), "application/json", status
        )

    def is_local(self) -> bool:
        host = self.headers.get("Host")
        origin = self.headers.get("Origin")
        if host in self.explorer_server.allowed_hosts and origin in (
            None,
            f"http://{host}",
        ):
            return True
        self.json(
            {"error": "Open the explorer from its localhost URL."}, HTTPStatus.FORBIDDEN
        )
        return False

    def do_GET(self) -> None:
        if not self.is_local():
            return
        url = urlsplit(self.path)
        path = url.path
        explorer = self.explorer_server.explorer
        try:
            route = path.split("/")
            if (
                len(route) == 4
                and route[1] == "api"
                and route[2] in {"exceptions", "source", "dependency-map", "compare"}
                and route[3] in explorer.demos
            ):
                kind, corpus = route[2:]
                query = parse_qs(url.query)
                source = query.get("file", [None])[0]
                scope = query.get("scope", [None])[0]
                if kind == "exceptions":
                    self.json(
                        explorer.exceptions(
                            corpus, source, scope, query.get("variable", [None])[0]
                        )
                    )
                elif kind == "source":
                    line = int(query.get("line", ["0"])[0])
                    self.json(explorer.source(corpus, source, line))
                elif kind == "dependency-map":
                    self.json(explorer.dependency_map(corpus, source))
                else:
                    self.json(
                        explorer.compare_dependencies(
                            corpus,
                            source,
                            query.get("other", [None])[0],
                            query.get("other_file", [None])[0],
                            scope,
                        )
                    )
            elif path in {"/api/corpora", "/api/demos"}:
                self.json(
                    {
                        name: {
                            **{
                                key: value
                                for key, value in demo.items()
                                if key not in {"fields", "defaults", "projection"}
                            },
                            "configured_workflows": bool(
                                explorer.configured_workflows(name)
                            ),
                            "scenario_available": bool(
                                demo.get("nodes")
                                and demo.get("scenario_entry", demo["entry"])
                                in demo["files"]
                            ),
                        }
                        for name, demo in explorer.demos.items()
                    }
                )
            elif (
                path.startswith("/api/outline/")
                and path.rsplit("/", 1)[-1] in explorer.demos
            ):
                self.json(explorer.outline(path.rsplit("/", 1)[-1]))
            elif (
                path.startswith("/api/examples/")
                and path.rsplit("/", 1)[-1] in explorer.demos
            ):
                case_id = parse_qs(url.query).get("case", [None])[0]
                self.json(explorer.examples_catalog(path.rsplit("/", 1)[-1], case_id))
            elif (
                path.startswith("/api/scenarios/")
                and path.rsplit("/", 1)[-1] in explorer.demos
            ):
                file = parse_qs(url.query).get("file", [None])[0]
                self.json(explorer.scenarios(path.rsplit("/", 1)[-1], file))
            elif (
                path.startswith("/api/scenario/")
                and path.rsplit("/", 1)[-1] in explorer.demos
            ):
                self.json(explorer.scenario(path.rsplit("/", 1)[-1]))
            elif (
                path.startswith("/api/workflow/")
                and path.rsplit("/", 1)[-1] in explorer.demos
            ):
                self.json(explorer.workflow(path.rsplit("/", 1)[-1]))
            elif (
                path.startswith("/api/scope/")
                and path.rsplit("/", 1)[-1] in explorer.demos
            ):
                query = parse_qs(url.query)
                file = query.get("file", [None])[0]
                scope = query.get("scope", [None])[0]
                self.json(explorer.discover(path.rsplit("/", 1)[-1], file, scope))
            elif (
                path.startswith("/api/dependencies/")
                and path.rsplit("/", 1)[-1] in explorer.demos
            ):
                query = parse_qs(url.query)
                file = query.get("file", [None])[0]
                name = path.rsplit("/", 1)[-1]
                graph = explorer.dependencies(
                    name, file, whole_program=query.get("whole") == ["1"]
                )
                if query.get("include_provenance") == ["1"]:
                    source = (
                        graph.get("compiled_file")
                        or file
                        or explorer.demo(name)["entry"]
                    )
                    graph = {**graph, "provenance": explorer.provenance(name, source)}
                self.json(graph)
            else:
                self.json({"error": "Page not found."}, HTTPStatus.NOT_FOUND)
        except (ReplayError, OSError, ValueError, StopIteration, KeyError) as error:
            self.json({"error": str(error)}, HTTPStatus.UNPROCESSABLE_ENTITY)

    def do_POST(self) -> None:
        if not self.is_local():
            return
        url = urlsplit(self.path)
        parts = url.path.split("/")
        if (
            len(parts) != 4
            or parts[1] != "api"
            or parts[2] not in ("evaluate", "scope")
            or parts[3] not in self.explorer_server.explorer.demos
        ):
            self.json({"error": "Scenario not found."}, HTTPStatus.NOT_FOUND)
            return
        if self.headers.get_content_type() != "application/json":
            self.json(
                {"error": "Send the editable inputs as JSON."},
                HTTPStatus.UNSUPPORTED_MEDIA_TYPE,
            )
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            size = 0
        limit = 1024 * 1024 if parts[2] == "scope" else MAX_REQUEST
        if not 0 < size <= limit:
            self.json({"error": "Invalid request size."}, HTTPStatus.BAD_REQUEST)
            return
        self.connection.settimeout(10)
        explorer = self.explorer_server.explorer
        facts: object = None
        try:
            facts = json.loads(self.rfile.read(size))
            if parts[2] == "scope":
                query = parse_qs(url.query)
                self.json(
                    explorer.replay_scope(
                        parts[3],
                        query.get("file", [None])[0],
                        query.get("scope", [None])[0],
                        facts,
                        check_required=query.get("validate") != ["catala"],
                    )
                )
            else:
                self.json(explorer.evaluate(parts[3], facts))
        except InputError as error:
            self.json(
                {"error": str(error), "inputs": error.paths}, HTTPStatus.BAD_REQUEST
            )
        except (ValueError, TimeoutError) as error:
            self.json({"error": str(error)}, HTTPStatus.BAD_REQUEST)
        except ReplayError as error:
            self.json(
                explorer.replay_diagnostic(parts[3], error, facts),
                HTTPStatus.UNPROCESSABLE_ENTITY,
            )


def stop_on_terminate(_signum: int, _frame: FrameType | None) -> NoReturn:
    raise KeyboardInterrupt


def serve_with_frontend(server: ExplorerServer, port: int) -> None:
    thread = Thread(target=server.serve_forever)
    thread.start()
    try:
        args = [
            "node",
            str(PROJECT / "web/server.mjs"),
            str(port),
            str(server.server_port),
        ]
        # Keep Node in the same foreground session. Terminating this launcher
        # closes the frontend first and then shuts down the Python API.
        with subprocess.Popen(args) as frontend:
            try:
                code = frontend.wait()
                if code:
                    raise OSError(f"Frontend server exited with status {code}.")
            finally:
                if frontend.poll() is None:
                    frontend.terminate()
                    frontend.wait()
    finally:
        server.shutdown()
        thread.join()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--examples", type=Path, help="Local catala-examples checkout")
    parser.add_argument(
        "--pack",
        action="append",
        type=Path,
        default=[],
        help="Load a local corpus pack manifest (repeatable)",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=8765,
        help="Frontend port when starting both servers, or API port in API-only mode "
        "(default: %(default)s; 0 selects a free port).",
    )
    parser.add_argument(
        "--corpus",
        action="append",
        type=Path,
        default=[],
        help="Add a local Catala corpus (can be repeated)",
    )
    parser.add_argument(
        "--frontend", action="store_true", help="Also start the frontend server"
    )
    parser.add_argument("--replace", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    configure_logging()
    try:
        explorer = Explorer(args.examples, args.corpus, packs=args.pack)
    except ValueError as error:
        parser.error(str(error))
    signal.signal(signal.SIGTERM, stop_on_terminate)
    try:
        with replace_servers(PROJECT) if args.replace else nullcontext():
            server = ExplorerServer(
                ("127.0.0.1", 0 if args.frontend else args.port), explorer
            )
        with server:
            event(
                logging.INFO,
                "api.started",
                port=server.server_port,
                corpus_count=len(explorer.demos),
            )
            if args.frontend:
                serve_with_frontend(server, args.port)
            else:
                print(
                    f"Catala Explorer API at http://127.0.0.1:{server.server_port}",
                    flush=True,
                )
                server.serve_forever()
    except KeyboardInterrupt:
        pass
    except OSError as error:
        parser.error(str(error))
    finally:
        explorer.close()


if __name__ == "__main__":
    main()
