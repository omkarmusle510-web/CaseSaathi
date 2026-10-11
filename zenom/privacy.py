"""Local-only input limits and non-content telemetry helpers."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from typing import Any, Dict, Mapping, Optional


class PrivacyError(ValueError):
    """Raised when a request violates a local privacy or resource boundary."""


@dataclass(frozen=True)
class PrivacyPolicy:
    max_body_bytes: int = 1_000_000
    max_text_chars: int = 200_000
    max_source_name_chars: int = 240
    outbound_network: bool = False
    persist_raw_content: bool = False
    max_sources: int = 100
    max_chunks: int = 2000

    def validate_text(self, text: str, field_name: str = "text") -> None:
        if not isinstance(text, str):
            raise PrivacyError(f"{field_name} must be a string")
        if len(text) > self.max_text_chars:
            raise PrivacyError(
                f"{field_name} exceeds the {self.max_text_chars}-character limit"
            )

    def validate_source_name(self, name: str) -> None:
        self.validate_text(name, "source_name")
        if len(name) > self.max_source_name_chars:
            raise PrivacyError("source_name is too long")


def content_hash(text: str) -> str:
    """Hash canonical content without retaining it in telemetry."""

    return "sha256:" + hashlib.sha256(text.encode("utf-8")).hexdigest()


def request_metadata(payload: Mapping[str, Any]) -> Dict[str, Any]:
    """Return safe request metadata; never include raw text or bytes."""

    content = payload.get("content")
    extracted = payload.get("extracted_text")
    base64_content = payload.get("content_base64")
    lengths = {
        "content_chars": len(content) if isinstance(content, str) else 0,
        "extracted_text_chars": len(extracted) if isinstance(extracted, str) else 0,
        "encoded_content_chars": len(base64_content)
        if isinstance(base64_content, str)
        else 0,
    }
    return {
        "modality": payload.get("modality"),
        "source_name_present": bool(payload.get("source_name")),
        "has_content": bool(content or extracted or base64_content),
        **lengths,
    }
