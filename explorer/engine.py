"""Run local Catala fixtures and expose trace evidence for the guided graphs."""

from __future__ import annotations

import json
import logging
import re
import shutil
import subprocess
from collections.abc import Sequence
from datetime import date
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
from time import perf_counter

from .diagnostics import event

from .compiler_views import (
    corpus_map,
    exception_tree,
    scope_comparison,
    working_revision,
)
from .corpus import Corpus, configured_paths
from .discovery import describe_scope, observe_scope, scope_signature
from .json_types import JsonObject
from .outline import source_outline
from .pack import CorpusPack
from .replay_diagnostic import compiler_input_paths, compiler_source_locations
from .trace import (
    at,
    call_sequence,
    excerpt,
    project_configured,
    project_import,
)

PROJECT = Path(__file__).resolve().parents[1]
FIXTURES = Path(__file__).with_name("fixtures")
SCENARIOS = PROJECT / "examples/scenarios"
CORPUS_PRESETS = PROJECT / "examples/corpora.json"


class InputError(ValueError):
    """An input failed validation before reaching the compiler."""

    def __init__(self, message: str, *, paths: Sequence[str] = ()) -> None:
        super().__init__(message)
        self.paths = list(paths)


class ReplayError(RuntimeError):
    """A local corpus, compiler, or trace was unavailable."""

    def __init__(
        self,
        message: str,
        *,
        compiler_root: Path | None = None,
        diagnostic: str | None = None,
    ) -> None:
        super().__init__(message)
        self.compiler_root = compiler_root
        self.diagnostic = diagnostic or message


def load_scenario(path: Path) -> JsonObject:
    try:
        content = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    try:
        scenario: object = json.loads(content)
    except ValueError as error:
        raise ValueError(f"{path}: {error}") from error
    if not isinstance(scenario, dict):
        raise ValueError(f"{path}: scenario must be a JSON object.")
    return scenario


class Explorer:
    def __init__(
        self,
        examples: str | Path | None = None,
        corpora: Sequence[str | Path] = (),
        *,
        packs: Sequence[str | Path] = (),
    ) -> None:
        presets = load_scenario(CORPUS_PRESETS)
        overrides = {"examples": examples}
        self._roots = {
            key: (
                Path(override)
                if (override := overrides.get(key)) is not None
                else PROJECT / Path(default).expanduser()
            ).resolve()
            for key, default in presets.get("roots", {}).items()
        }
        self._presets: dict[str, JsonObject] = presets.get("corpora", {})
        self.corpora = {
            f"local-{index}": Corpus.open(root) for index, root in enumerate(corpora, 1)
        }
        builtins = {}
        for name, preset in self._presets.items():
            source_directory = preset["sources"]
            scenario_entry = preset["scenario_entry"]
            files = Corpus.scan(self._roots[preset["root"]], source_directory)
            catalog = Corpus.native_catalog(
                preset.get("title", source_directory),
                Corpus.preferred_entry(files) if files else scenario_entry,
                files,
            )
            builtins[name] = {
                **catalog,
                **load_scenario(SCENARIOS / f"{name}.json"),
                "entry": catalog["entry"],
                "scenario_entry": scenario_entry,
                "files": catalog["files"],
            }
        self.demos = {name: corpus.config for name, corpus in self.corpora.items()}
        self.packs: dict[str, CorpusPack] = {}
        for manifest in packs:
            pack = CorpusPack.open(manifest)
            if pack.id in self.demos or pack.id in builtins:
                raise ValueError(f"Duplicate corpus id {pack.id} in {manifest}.")
            self.packs[pack.id] = pack
            self.demos[pack.id] = pack.catalog
        self.demos.update(builtins)
        for name in self.corpora:
            demo = self.demos[name]
            if "defaults" in demo:
                validate(demo, demo["defaults"])
        self._workspace = TemporaryDirectory(prefix="catala-explorer-")
        self.scratch = Path(self._workspace.name)
        self._build_lock = Lock()
        self._shadow_lock = Lock()

    def close(self) -> None:
        self._workspace.cleanup()

    def demo(self, name: str) -> JsonObject:
        return self.demos[name]

    def example_cases(self, name: str) -> dict[str, JsonObject]:
        files = set(self.demo(name)["files"])
        root = (
            self.corpora[name].root
            if name in self.corpora
            else self._root(name)
            if files
            else None
        )
        pack = self.packs.get(name)
        folders = {
            f"pack-{index}": folder
            for index, folder in enumerate(pack.replays if pack else (), 1)
        }
        if root is not None and (root / "examples").resolve() not in folders.values():
            folders["corpus"] = root / "examples"
        cases: dict[str, JsonObject] = {}
        for origin, folder in folders.items():
            resolved_folder = folder.resolve()
            for path in sorted(folder.rglob("*.json")):
                if (
                    not path.resolve().is_relative_to(resolved_folder)
                    or not path.is_file()
                ):
                    continue
                try:
                    bundle: JsonObject = load_scenario(path)
                except (OSError, ValueError):
                    continue
                file: object = bundle.get("file")
                scope: object = bundle.get("scope")
                entries: object = bundle.get("cases")
                if (
                    not isinstance(file, str)
                    or file not in files
                    or not isinstance(scope, str)
                    or not isinstance(entries, list)
                ):
                    continue
                for position, raw_case in enumerate(entries, start=1):
                    case: JsonObject = raw_case if isinstance(raw_case, dict) else {}
                    label: object = case.get("label")
                    facts: object = case.get("facts")
                    if not isinstance(label, str) or not isinstance(facts, dict):
                        continue
                    case_id = f"{origin}/{path.relative_to(folder).as_posix()}#{position}:{label}"
                    cases[case_id] = {
                        "id": case_id,
                        "label": label,
                        "file": file,
                        "scope": scope,
                        "source": case.get("source"),
                        "facts": facts,
                    }
        return cases

    def examples_catalog(self, name: str, case_id: str | None) -> JsonObject:
        cases = self.example_cases(name)
        if case_id is not None:
            if case_id not in cases:
                raise InputError("Select an example from the corpus.")
            return cases[case_id]
        return {
            "cases": [
                {key: value for key, value in case.items() if key != "facts"}
                for case in cases.values()
            ]
        }

    @lru_cache(maxsize=32)
    def _outline(self, name: str) -> JsonObject:
        files: list[str] = self.demo(name)["files"]
        if not files:
            return {"scopes": [], "files": []}
        root = self.corpora[name].root if name in self.corpora else self._root(name)
        sources = [file for file in files if not Corpus.is_test_source(file)]
        return {"scopes": source_outline(root, sources), "files": sources}

    def outline(self, name: str) -> JsonObject:
        outline = self._outline(name)
        return {
            "files": outline["files"],
            "scopes": [
                {key: value for key, value in item.items() if key != "input_only"}
                for item in outline["scopes"]
            ],
        }

    @lru_cache(maxsize=32)
    def scenarios(self, name: str, file: str | None = None) -> JsonObject:
        files = [
            source
            for source in self.demo(name)["files"]
            if not Corpus.is_test_source(source)
        ]
        if file is None:
            return {"files": files}
        if file not in files:
            raise InputError("Select a scenario source from the corpus.")
        graph = self.dependencies(name, file)
        compiled: str = graph.get("compiled_file") or file
        tests = self.test_scopes(name, file)
        scopes = (
            []
            if Corpus.is_test_source(compiled)
            else [scope for scope in graph["intra_scopes"] if scope not in tests]
        )
        return {"scopes": scopes}

    def test_scopes(self, name: str, file: str) -> set[str]:
        graph = self.dependencies(name, file)
        compiled: str = graph.get("compiled_file") or file
        root, _ = self._compiler_context(name)
        return Corpus.test_scopes(root, compiled).intersection(graph["intra_scopes"])

    def _root(self, name: str) -> Path:
        if pack := self.packs.get(name):
            return pack.root
        flag = self._presets[name]["root"]
        root = self._roots[flag]
        if not self.demos[name]["files"]:
            raise ReplayError(
                f"Corpus source is missing under {root}. Pass --{flag} to select its checkout."
            )
        return root

    @lru_cache(maxsize=32)
    def _compiler_context(self, name: str) -> tuple[Path, list[str]]:
        if name in self.corpora:
            corpus = self.corpora[name]
            return corpus.root, corpus.include_flags()
        root = self._root(name)
        files: list[str] = self.demos[name]["files"]
        directories = sorted({Path(file).parent.as_posix() for file in files})
        return root, [arg for path in directories for arg in ("-I", path)]

    @staticmethod
    def _run(args: list[str], root: Path) -> str:
        tool, command = args[:2]
        started = perf_counter()
        event(logging.DEBUG, "compiler.started", tool=tool, command=command)
        try:
            result = subprocess.run(
                args,
                cwd=root,
                capture_output=True,
                encoding="utf-8",
                timeout=45,
                check=False,
            )
        except FileNotFoundError as error:
            event(logging.WARNING, "compiler.unavailable", tool=tool, command=command)
            raise ReplayError(
                f"{args[0]} was not found. Put Catala and Clerk on PATH."
            ) from error
        except subprocess.TimeoutExpired as error:
            event(logging.WARNING, "compiler.timeout", tool=tool, command=command)
            raise ReplayError(f"{args[0]} did not finish within 45 seconds.") from error
        event(
            logging.WARNING if result.returncode else logging.DEBUG,
            "compiler.finished",
            tool=tool,
            command=command,
            duration_ms=round((perf_counter() - started) * 1000),
            exit_code=result.returncode,
        )
        if result.returncode:
            diagnostic = (result.stderr or result.stdout).strip()
            message = diagnostic
            if len(diagnostic) > 7000:
                details = diagnostic.partition("Expected JSON object of the form:")[
                    0
                ].rstrip()
                message = (
                    details
                    if len(details) < len(diagnostic) and len(details) <= 7000
                    else diagnostic[:4000] + "\n…\n" + diagnostic[-2997:]
                )
            raise ReplayError(message, compiler_root=root, diagnostic=diagnostic)
        return result.stdout

    def _stdlib(self) -> Path:
        with self._build_lock:
            root = self.scratch / "stdlib"
            target = root / "_build/libcatala"
            if not (target / "stdlib_en.catala_en").is_file():
                root.mkdir(exist_ok=True)
                (root / "clerk.toml").write_text(
                    '[project]\nname = "explorer-stdlib"\n', encoding="utf-8"
                )
                self._run(["clerk", "start"], root)
            return target

    def _shadow_settings(self, name: str) -> JsonObject | None:
        return self._presets.get(name, {}).get("shadow")

    def _shadow_project(self, name: str, include_dirs: list[str]) -> Path:
        # Build external modules in a separate Clerk project.
        shadow = self.scratch / f"build-{name}"
        if not (shadow / "clerk.toml").is_file():
            shadow.mkdir(exist_ok=True)
            root = self._root(name)
            for directory in include_dirs:
                shutil.copytree(
                    root / directory, shadow / directory, dirs_exist_ok=True
                )
            (shadow / "clerk.toml").write_text(
                f'[project]\nname = "explorer"\ninclude_dirs = {json.dumps(include_dirs)}\n',
                encoding="utf-8",
            )
        return shadow

    @lru_cache(maxsize=32)
    def _scenario_scope(self, name: str) -> tuple[str, str] | None:
        if pack := self.packs.get(name):
            return pack.scenario
        if name in self.corpora:
            fixture = self.demo(name).get("fixture")
            return (
                (fixture, self.demo(name)["scope"])
                if fixture and not fixture.endswith(".in")
                else None
            )
        preset = self._presets[name]
        fixture = FIXTURES / preset["fixture"]
        settings = self._shadow_settings(name)
        if settings and (file := settings.get("fixture_target")):
            with self._shadow_lock:
                target = self._shadow_project(name, settings["include_dirs"]) / file
                if not target.is_file():
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(fixture, target)
            return file, preset["fixture_scope"]
        return str(fixture), preset["fixture_scope"]

    @lru_cache(maxsize=32)
    def scenario(self, name: str) -> JsonObject:
        demo = self.demo(name)
        if "defaults" not in demo:
            raise InputError("This corpus has no guided scenario.")
        target = self._scenario_scope(name)
        if target is None:
            return {"fields": demo["fields"], "defaults": demo["defaults"]}
        file, scope = target
        root, includes = self._compiler_context(name)
        if settings := self._shadow_settings(name):
            with self._shadow_lock:
                root = self._shadow_project(name, settings["include_dirs"])
        signature = scope_signature(*self._scope_schemas(root, includes, file, scope))
        controls = {field["id"]: field for field in demo.get("fields", [])}
        fields = [
            {**field, **controls.get(field["id"], {})} for field in signature["fields"]
        ]
        defaults = demo.get("defaults", {})
        return {
            **signature,
            "fields": fields,
            "defaults": {
                field["id"]: defaults[field["id"]]
                for field in fields
                if field["id"] in defaults
            },
        }

    def evaluate(self, name: str, facts: object) -> JsonObject:
        demo = self.demo(name)
        if "defaults" not in demo:
            raise InputError(
                "Add a catala-explorer.json scenario manifest to replay this corpus."
            )
        signature = self.scenario(name)
        typed = validate({**demo, **signature}, facts)
        reference: str = demo.get("scenario_entry") or demo["entry"]
        if name in self.corpora and "input_schema" not in signature:
            return {
                **self._evaluate_import(self.corpora[name], typed),
                "provenance": self.provenance(name, reference),
            }
        target = self._scenario_scope(name)
        assert target is not None
        file, scope = target
        with TemporaryDirectory(prefix="run-", dir=self.scratch) as temporary:
            trace = Path(temporary) / "trace.json"
            source_roots = self._interpret_scope(name, file, scope, typed, trace)
            try:
                scenario = json.loads(trace.read_text(encoding="utf-8"))[0]
                if name in self.corpora:
                    corpus = self.corpora[name]
                    return {
                        "facts": typed,
                        "nodes": project_import(
                            corpus, scenario, corpus.root / file, typed
                        ),
                        "calls": call_sequence(scenario, source_roots),
                        "provenance": self.provenance(name, reference),
                    }
                projection = project_configured(
                    demo["projection"], scenario, source_roots, typed
                )
                calls = call_sequence(scenario, source_roots)
            except (OSError, KeyError, ValueError, IndexError, TypeError) as error:
                raise ReplayError(
                    f"The trace did not contain the expected {name} evidence: {error}"
                ) from error

            return {
                "facts": typed,
                "nodes": projection,
                "calls": calls,
                "provenance": self.provenance(name, reference),
            }

    def _evaluate_import(self, corpus: Corpus, facts: JsonObject) -> JsonObject:
        config = corpus.config
        template = corpus.root / config["fixture"]
        raw = template.read_text(encoding="utf-8")
        try:
            language = (
                template.name.removesuffix(".in").split(".catala_")[-1].split(".")[0]
            )
            source = re.sub(
                r"@([a-z][a-z0-9_]*)@",
                lambda match: literal(facts[match[1]], language),
                raw,
            )
        except KeyError as error:
            raise ReplayError(
                f"Fixture refers to unknown editable field {error}."
            ) from error
        suffix = ".catala_" + template.name.removesuffix(".in").split(".catala_")[-1]
        with TemporaryDirectory(prefix="run-", dir=self.scratch) as temporary:
            work = Path(temporary)
            module = work / ("scenario" + suffix)
            module.write_text(source, encoding="utf-8")
            trace = work / "trace.json"
            self._run(
                [
                    "catala",
                    "interpret",
                    "-W",
                    "--disable-warnings",
                    "--bin=_build",
                    f"--stdlib={self._stdlib()}",
                    *corpus.include_flags(),
                    "-s",
                    config["scope"],
                    f"--trace={trace}",
                    "--trace-format=json",
                    str(module),
                ],
                corpus.root,
            )
            try:
                scenario = json.loads(trace.read_text(encoding="utf-8"))[0]
                nodes = project_import(corpus, scenario, module, facts)
                calls = call_sequence(scenario, (corpus.root,))
            except (OSError, KeyError, ValueError, IndexError, TypeError) as error:
                raise ReplayError(
                    f"The trace did not contain usable scenario evidence: {error}"
                ) from error
        return {"facts": facts, "nodes": nodes, "calls": calls}

    @lru_cache(maxsize=32)
    def dependencies(
        self, name: str, file: str | None = None, *, whole_program: bool = False
    ) -> JsonObject:
        return self._dependencies(name, file, whole_program=whole_program)

    def _dependencies(
        self, name: str, file: str | None = None, *, whole_program: bool = False
    ) -> JsonObject:
        demo = self.demos[name]
        if file is not None and file not in demo["files"]:
            raise ReplayError("That file is outside the discovered corpus sources.")
        relative: str = file or demo["entry"]
        root, includes = self._compiler_context(name)
        command = [
            "catala",
            "dependency-graph",
            "--disable-warnings",
            *(["-W"] if whole_program else []),
            f"--stdlib={self._stdlib()}",
            *includes,
        ]
        if whole_program:
            compiled = self._dependencies(name, file).get("compiled_file") or relative
            graph: JsonObject = json.loads(self._run([*command, compiled], root))
            return graph
        try:
            graph = json.loads(self._run([*command, relative], root))
        except ReplayError:
            for parent in self._including_sources(name, relative):
                try:
                    graph = json.loads(self._run([*command, parent], root))
                except ReplayError:
                    continue
                return {**graph, "compiled_file": parent}
            raise
        return graph

    @lru_cache(maxsize=16)
    def _include_index(self, name: str) -> dict[str, list[str]]:
        root, _ = self._compiler_context(name)
        return Corpus.included_by(root, self.demo(name)["files"])

    def _including_sources(self, name: str, file: str) -> list[str]:
        by_source = self._include_index(name)
        seen = {file}
        candidates: list[str] = []
        pending = [file]
        for current in pending:
            for parent in by_source.get(current, []):
                if parent not in seen:
                    seen.add(parent)
                    pending.append(parent)
                    candidates.append(parent)
        entry = self.demo(name)["entry"]
        return sorted(candidates, key=lambda source: source != entry)

    @lru_cache(maxsize=1)
    def _compiler_version(self) -> str | None:
        try:
            return self._run(["catala", "--version"], self.scratch).strip()
        except ReplayError:
            return None

    def provenance(self, name: str, file: str) -> JsonObject:
        root, _ = self._compiler_context(name)
        return {
            "corpus": name,
            "file": file,
            "compiler_version": self._compiler_version(),
            **working_revision(root),
        }

    def source(self, name: str, file: str | None, line: int) -> JsonObject:
        root, _ = self._compiler_context(name)
        if file is None:
            raise InputError("Select a discovered source file.")
        candidate = (root / file).resolve()
        if (
            not candidate.is_relative_to(root)
            or candidate.relative_to(root).as_posix() not in self.demo(name)["files"]
        ):
            raise ReplayError("That file is outside the discovered corpus sources.")
        result = excerpt(at(str(candidate), line), (root,))
        if (
            result is None
            or line < 1
            or line >= result["first"] + len(result["text"].split("\n"))
        ):
            raise InputError("Source line is outside the selected file.")
        return result

    def replay_diagnostic(
        self, name: str, error: ReplayError, facts: object
    ) -> JsonObject:
        payload: JsonObject = {"error": str(error)}
        if error.compiler_root is None:
            return payload
        root, _ = self._compiler_context(name)
        if isinstance(facts, dict):
            payload["inputs"] = compiler_input_paths(error.diagnostic, facts)
        payload["sources"] = compiler_source_locations(
            error.diagnostic, error.compiler_root, root, set(self.demo(name)["files"])
        )
        return payload

    def _rule_variables(
        self, name: str, file: str, scope: str, graph: JsonObject
    ) -> list[str]:
        compiled = graph.get("compiled_file", file)
        declarations = [
            item
            for item in self._outline(name)["scopes"]
            if item["scope"] == scope
            and (
                item["file"] in (file, compiled)
                or compiled in self._including_sources(name, item["file"])
            )
        ]
        excluded = {"assert"}
        if len(declarations) == 1:
            excluded.update(declarations[0]["input_only"])
        return [
            variable
            for variable in graph["intra_scopes"][scope]["nodes"].values()
            if variable not in excluded
        ]

    @lru_cache(maxsize=64)
    def exceptions(
        self,
        name: str,
        file: str | None,
        scope: str | None,
        variable: str | None,
    ) -> JsonObject:
        if not file or not scope or not variable:
            raise InputError("Select a source, scope, and variable.")
        graph = self.dependencies(name, file)
        selected = graph["intra_scopes"].get(scope)
        if selected is None or variable not in selected["nodes"].values():
            raise InputError("Select a variable that Catala exposes for this scope.")
        if variable not in self._rule_variables(name, file, scope, graph):
            return {
                "scope": scope,
                "variable": variable,
                "trees": [],
                "reason": "Assertions are shown in the dependency graph."
                if variable == "assert"
                else "This variable is supplied as a scope input.",
            }
        root, includes = self._compiler_context(name)
        compiled = graph.get("compiled_file") or file
        raw = self._run(
            [
                "catala",
                "exceptions",
                "--disable-warnings",
                "--output-format=json",
                f"--stdlib={self._stdlib()}",
                *includes,
                "-s",
                scope,
                "-v",
                variable.replace("@", "."),
                compiled,
            ],
            root,
        )
        return exception_tree(json.loads(raw), root)

    def dependency_map(self, name: str, file: str | None) -> JsonObject:
        selected: str = file or self.demo(name)["entry"]
        graph = self.dependencies(name, selected, whole_program=True)
        compiled: str = (
            self.dependencies(name, selected).get("compiled_file") or selected
        )
        return corpus_map(graph, compiled, self.demo(name)["files"])

    def compare_dependencies(
        self,
        name: str,
        file: str | None,
        other: str | None,
        other_file: str | None,
        scope: str | None,
    ) -> JsonObject:
        if (
            not file
            or not other
            or other not in self.demos
            or not other_file
            or not scope
        ):
            raise InputError("Select both local corpus sources and a scope.")
        before = self._dependencies(name, file, whole_program=True)
        after = self._dependencies(other, other_file, whole_program=True)
        if scope not in before["intra_scopes"] and scope not in after["intra_scopes"]:
            raise InputError("Catala did not expose this scope in either source.")
        return {
            **scope_comparison(before, after, scope),
            "before": self.provenance(name, file),
            "after": self.provenance(other, other_file),
        }

    @lru_cache(maxsize=32)
    def discover(self, name: str, file: str | None, scope: str | None) -> JsonObject:
        if not file:
            raise InputError("Select a source file.")
        graph = self.dependencies(name, file)
        graphs = graph["intra_scopes"]
        if scope is None or scope not in graphs:
            raise InputError("Select a scope declared in this file.")
        root, includes = self._compiler_context(name)
        compiled = graph.get("compiled_file", file)
        inputs, outputs = self._scope_schemas(root, includes, compiled, scope)
        return {
            **describe_scope(scope, graphs[scope], inputs, outputs),
            "compiled_file": compiled,
            "scopes": list(graphs),
            "rule_variables": self._rule_variables(name, file, scope, graph),
        }

    def _scope_schemas(
        self, root: Path, includes: list[str], file: str, scope: str
    ) -> tuple[JsonObject, JsonObject]:
        schemas = self._run(
            [
                "catala",
                "json-schema",
                "--disable-warnings",
                f"--stdlib={self._stdlib()}",
                *includes,
                "-s",
                scope,
                file,
            ],
            root,
        )
        inputs, outputs = json.loads(schemas)
        return inputs, outputs

    def replay_scope(
        self,
        name: str,
        file: str | None,
        scope: str | None,
        facts: object,
        *,
        check_required: bool = True,
    ) -> JsonObject:
        if file is None or scope is None:
            raise InputError("Select a source file and scope.")
        description = self.discover(name, file, scope)
        fields = {field["id"]: field for field in description["fields"]}
        if not isinstance(facts, dict) or set(facts) - fields.keys():
            raise InputError("Provide JSON values for the discovered inputs.")
        missing = sorted(
            key
            for key, field in fields.items()
            if field["required"] and key not in facts
        )
        if check_required and missing:
            raise InputError(
                "Supply the required inputs: " + ", ".join(missing), paths=missing
            )
        with TemporaryDirectory(prefix="scope-", dir=self.scratch) as temporary:
            trace = Path(temporary) / "trace.json"
            source_roots = self._interpret_scope(
                name, description["compiled_file"], scope, facts, trace
            )
            try:
                observed = json.loads(trace.read_text(encoding="utf-8"))[0]
                nodes = observe_scope(description, observed, source_roots[0])
                calls = call_sequence(observed, source_roots)
            except (OSError, KeyError, ValueError, IndexError, TypeError) as error:
                raise ReplayError(f"Could not read the scope trace: {error}") from error
        return {
            "facts": facts,
            "nodes": nodes,
            "calls": calls,
            "provenance": self.provenance(name, description["compiled_file"]),
        }

    def _run_traced(self, args: list[str], root: Path) -> None:
        try:
            self._run(args, root)
        except ReplayError as error:
            if 'Invalid_argument("embed_value")' not in str(error):
                raise
            # Catala can fail while tracing the exception itself. Evaluation without
            # tracing exposes the underlying rule error without fabricating evidence.
            event(logging.WARNING, "replay.retry_without_trace", tool=args[0])
            self._run(
                [
                    arg
                    for arg in args
                    if not arg.startswith(("--trace=", "--trace-format="))
                ],
                root,
            )
            raise ReplayError(
                "Catala evaluated the inputs but could not generate a trace."
            ) from error

    def _interpret_scope(
        self, name: str, file: str, scope: str, facts: JsonObject, trace: Path
    ) -> tuple[Path, ...]:
        root, includes = self._compiler_context(name)
        event(
            logging.DEBUG,
            "replay.started",
            corpus=name,
            file=file,
            scope=scope,
            input_count=len(facts),
        )
        inputs = trace.with_name("inputs.json")
        inputs.write_text(
            json.dumps(facts, ensure_ascii=False, allow_nan=False), encoding="utf-8"
        )
        options = [
            "-s",
            scope,
            f"--input={inputs}",
            f"--trace={trace}",
            "--trace-format=json",
        ]
        if settings := self._shadow_settings(name):
            with self._shadow_lock:
                shadow = self._shadow_project(name, settings["include_dirs"])
                self._run_traced(
                    ["clerk", "run", file, "-c--disable-warnings", *options],
                    shadow,
                )
            return shadow, root
        try:
            self._run_traced(
                [
                    "catala",
                    "interpret",
                    "-W",
                    "--disable-warnings",
                    "--bin=_build",
                    f"--stdlib={self._stdlib()}",
                    *includes,
                    *options,
                    file,
                ],
                root,
            )
        except ReplayError as error:
            # Separate module compilation can succeed when whole-program
            # interpretation hits an internal scope lookup error.
            if (
                "Unexpected error:" not in str(error)
                or "not found in map" not in str(error)
                or Path(file).is_absolute()
            ):
                raise
            with self._build_lock:
                shadow = self._replay_project(name, root)
                self._run_traced(
                    ["clerk", "run", file, "-c--disable-warnings", *options], shadow
                )
            return shadow, root
        return (root,)

    def _replay_project(self, name: str, root: Path) -> Path:
        shadow = self.scratch / f"replay-{name}"
        config = shadow / "clerk.toml"
        if not config.is_file():
            files = (
                self.corpora[name].files
                if name in self.corpora
                else self.demo(name)["files"]
            )
            for file in files:
                target = shadow / file
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(root / file, target)
            config.write_text(
                '[project]\nname = "explorer-replay"\ninclude_dirs = ["."]\n',
                encoding="utf-8",
            )
        return shadow

    @lru_cache(maxsize=32)
    def configured_workflows(self, name: str) -> list[JsonObject]:
        if pack := self.packs.get(name):
            return pack.spaces
        if name in self.corpora:
            root = self.corpora[name].root
        else:
            preset = self._presets[name]
            directory: str = preset.get("workflows") or preset["sources"]
            root = self._roots[preset["root"]] / directory
        return configured_paths(root)

    def workflow(self, name: str) -> JsonObject:
        files = set(self.demo(name)["files"])
        paths = []
        for space in self.configured_workflows(name):
            stages = []
            for stage in space["stages"]:
                file = stage.get("file")
                scope = stage.get("scope") or stage.get("clerk_scope")
                stages.append(
                    {
                        **stage,
                        "file": file
                        if isinstance(file, str) and file in files
                        else None,
                        "scope": scope if isinstance(scope, str) else None,
                    }
                )
            paths.append({**space, "stages": stages})
        return {"paths": paths}


def validate(demo: JsonObject, facts: object) -> JsonObject:
    fields = {field["id"]: field for field in demo["fields"]}
    required = {key for key, field in fields.items() if field.get("required", True)}
    if not isinstance(facts, dict) or not facts.keys() <= fields.keys():
        raise InputError("Supply the editable facts for this scenario.")
    if missing := sorted(required - facts.keys()):
        raise InputError("Supply the editable facts for this scenario.", paths=missing)
    for key, value in facts.items():
        field = fields[key]
        label = field["label"]
        if field["type"] == "date":
            try:
                parsed = date.fromisoformat(value)
            except (ValueError, TypeError) as error:
                raise InputError(
                    f"{label} needs a valid date in YYYY-MM-DD format.", paths=[key]
                ) from error
            if parsed.isoformat() != value or not field["min"] <= value <= field["max"]:
                raise InputError(
                    f"{label} must be between {field['min']} and {field['max']}.",
                    paths=[key],
                )
        elif field["type"] == "integer":
            if type(value) is not int or not field["min"] <= value <= field["max"]:
                raise InputError(
                    f"{label} needs a whole number between {field['min']} and {field['max']}.",
                    paths=[key],
                )
        elif field["type"] == "choice":
            if value not in [option["value"] for option in field["options"]]:
                raise InputError(
                    f"{label} needs one of the listed choices.", paths=[key]
                )
        elif field["type"] == "boolean" and type(value) is not bool:
            raise InputError(f"{label} needs a yes or no value.", paths=[key])
    return facts


def literal(value: object, language: str = "en") -> str:
    if isinstance(value, bool):
        return {
            "fr": ("faux", "vrai"),
            "pl": ("fałsz", "prawda"),
        }.get(language, ("false", "true"))[value]
    return str(value)
