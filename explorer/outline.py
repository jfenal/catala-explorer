"""A fast, source-level catalog of Catala scope declarations.

The compiler remains authoritative for signatures and executable scopes.
"""

import re
from pathlib import Path

from .corpus import CODE_BLOCK, TEST_DECLARATION, Corpus
from .json_types import JsonObject

SCOPE = re.compile(
    r"(?m)^[ \t]*(?:declaration +scope|déclaration +champ +d'application|"
    r"deklaracja +zakres)[ \t]+([^\W\d]\w*)[ \t]*:"
)
DECLARATION = re.compile(r"(?m)^[ \t]*(?:declaration|déclaration|deklaracja)\s+")
PORT = re.compile(
    r"(?m)^[ \t]*(input|entrée|wejście|context|contexte|kontekst|"
    r"internal|interne|wewnętrzny|output|résultat|wyjście)"
    r"[ \t]+(?:(output|résultat|wyjście)[ \t]+)?([^\W\d]\w*)"
)
INPUT_ONLY = {"input", "entrée", "wejście"}
INPUTS = INPUT_ONLY | {"context", "contexte", "kontekst"}
OUTPUTS = {"output", "résultat", "wyjście"}


def source_outline(root: Path, files: list[str]) -> list[JsonObject]:
    scopes: list[JsonObject] = []
    for file in files:
        path = (root / file).resolve()
        if not path.is_relative_to(root) or Corpus.is_test_source(file):
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeError):
            continue
        for block in CODE_BLOCK.finditer(text):
            body = block[1]
            tests = {match["scope"] for match in TEST_DECLARATION.finditer(body)}
            for match in SCOPE.finditer(body):
                if match[1] in tests:
                    continue
                declared_next = DECLARATION.search(body, match.end())
                fields = body[
                    match.end() : declared_next.start() if declared_next else None
                ]
                ports = [port.groups() for port in PORT.finditer(fields)]
                scopes.append(
                    {
                        "file": file,
                        "scope": match[1],
                        "line": text.count("\n", 0, block.start(1) + match.start()) + 1,
                        "inputs": [name for mode, _, name in ports if mode in INPUTS],
                        "input_only": [
                            name for mode, _, name in ports if mode in INPUT_ONLY
                        ],
                        "outputs": [
                            name
                            for mode, output, name in ports
                            if mode in OUTPUTS or output
                        ],
                    }
                )
    return scopes
