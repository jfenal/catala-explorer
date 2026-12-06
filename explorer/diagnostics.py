"""Structured local diagnostics without replay inputs or compiler diagnostics."""

import json
import logging
import os
from contextvars import ContextVar
from datetime import UTC, datetime

request_id: ContextVar[str | None] = ContextVar("request_id", default=None)
logger = logging.getLogger("catala_explorer")


def configure_logging() -> None:
    level = os.environ.get("CATALA_EXPLORER_LOG_LEVEL", "INFO").upper()
    logging.basicConfig(
        level=logging.getLevelNamesMapping().get(level, logging.INFO),
        format="%(message)s",
    )


def event(level: int, name: str, **fields: object) -> None:
    if logger.isEnabledFor(level):
        logger.log(
            level,
            json.dumps(
                {
                    "timestamp": datetime.now(UTC).isoformat(),
                    "layer": "python",
                    "level": logging.getLevelName(level).lower(),
                    "event": name,
                    "request_id": request_id.get(),
                    **fields,
                },
                ensure_ascii=False,
            ),
        )
