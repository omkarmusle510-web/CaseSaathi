"""Replaceable provider interfaces with honest unavailable defaults.

No implementation in this module performs network access. Future integrations
can implement these protocols behind explicit configuration and consent.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Protocol, Sequence

from .models import AnswerDraft, Chunk


class ProviderUnavailable(RuntimeError):
    """Raised when a capability has not been configured."""


class Extractor(Protocol):
    name: str

    def extract(self, modality: str, content: bytes, mime_type: str) -> str:
        """Return extracted text or raise ProviderUnavailable."""


class Embedder(Protocol):
    name: str

    def embed(self, text: str) -> Sequence[float]:
        """Return a provider-created vector for text."""


class Generator(Protocol):
    name: str

    def generate(self, query: str, evidence: List[Chunk]) -> AnswerDraft:
        """Return a structured answer whose citations can be validated."""


@dataclass(frozen=True)
class ProviderCapabilities:
    extractor: str = "unavailable"
    embedder: str = "fixture-only"
    generator: str = "unavailable"
    outbound_network: bool = False

    def to_dict(self) -> Dict[str, Any]:
        return {
            "extractor": self.extractor,
            "embedder": self.embedder,
            "generator": self.generator,
            "outbound_network": self.outbound_network,
        }


class UnavailableExtractor:
    name = "unavailable"

    def extract(self, modality: str, content: bytes, mime_type: str) -> str:
        raise ProviderUnavailable(
            "No OCR, vision, transcription, or document extractor is configured."
        )


class UnavailableEmbedder:
    name = "unavailable"

    def embed(self, text: str) -> Sequence[float]:
        raise ProviderUnavailable("No real embedding provider is configured.")


class UnavailableGenerator:
    name = "unavailable"

    def generate(self, query: str, evidence: List[Chunk]) -> AnswerDraft:
        raise ProviderUnavailable("No answer-generation provider is configured.")
