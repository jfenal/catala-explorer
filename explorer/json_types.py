"""Types at the compiler JSON and local HTTP boundaries."""

from typing import Any, TypeAlias

# Compiler records can contain corpus-defined types and variable names.
JsonObject: TypeAlias = dict[str, Any]
