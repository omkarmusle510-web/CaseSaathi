"""Runtime configuration with safe local defaults.

The initial repository has no authentication provider or model credentials. The
server therefore binds to localhost, performs no outbound calls, and fails
closed when a provider or approved corpus is unavailable.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    host: str = os.getenv("ZENOM_HOST", "127.0.0.1")
    port: int = int(os.getenv("ZENOM_PORT", "8787"))
    data_dir: Path = Path(os.getenv("ZENOM_DATA_DIR", "data/runtime"))
    corpus_path: Path = Path(os.getenv("ZENOM_CORPUS_PATH", "data/legal_sources.json"))
    generator_mode: str = os.getenv("ZENOM_GENERATOR_MODE", "off")
    max_input_chars: int = int(os.getenv("ZENOM_MAX_INPUT_CHARS", "12000"))
    max_file_bytes: int = int(os.getenv("ZENOM_MAX_FILE_BYTES", "5242880"))

    @property
    def database_path(self) -> Path:
        return self.data_dir / "zenom.sqlite3"


def load_settings() -> Settings:
    """Read settings at call time so tests can control their environment."""

    return Settings(
        host=os.getenv("ZENOM_HOST", "127.0.0.1"),
        port=int(os.getenv("ZENOM_PORT", "8787")),
        data_dir=Path(os.getenv("ZENOM_DATA_DIR", "data/runtime")),
        corpus_path=Path(os.getenv("ZENOM_CORPUS_PATH", "data/legal_sources.json")),
        generator_mode=os.getenv("ZENOM_GENERATOR_MODE", "off"),
        max_input_chars=int(os.getenv("ZENOM_MAX_INPUT_CHARS", "12000")),
        max_file_bytes=int(os.getenv("ZENOM_MAX_FILE_BYTES", "5242880")),
    )
