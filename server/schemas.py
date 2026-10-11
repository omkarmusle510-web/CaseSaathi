"""Typed internal and API contracts.

These dataclasses intentionally keep observations, interpretations, and legal
source passages separate. JSON serialization is handled by ``to_jsonable``.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any


@dataclass
class SourceProvenance:
    modality: str
    evidence_id: str | None = None
    source_name: str | None = None
    extraction_method: str = "user-provided"
    confidence: float | None = None
    page: int | None = None
    char_start: int | None = None
    char_end: int | None = None


@dataclass
class Observation:
    value: str
    kind: str
    provenance: SourceProvenance
    confidence: float | None = None


@dataclass
class NormalizedInput:
    question: str
    combined_text: str
    language: str
    source_provenance: list[SourceProvenance] = field(default_factory=list)
    observations: list[Observation] = field(default_factory=list)
    uncertainties: list[str] = field(default_factory=list)
    urgency_indicators: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


@dataclass
class Chunk:
    chunk_id: str
    source_id: str
    text: str
    source_title: str
    canonical_url: str
    institution: str
    section: str | None
    jurisdiction: str | None
    source_version: str | None
    source_hash: str
    char_start: int
    char_end: int
    approved: bool = False
    vector: list[float] | None = None


@dataclass
class RetrievedChunk:
    chunk: Chunk
    lexical_score: float | None = None
    dense_score: float | None = None
    hybrid_score: float = 0.0
    lexical_rank: int | None = None
    dense_rank: int | None = None


@dataclass
class Citation:
    chunk_id: str
    source_id: str
    source_title: str
    url: str
    section: str | None
    quote: str
    start: int
    end: int
    source_hash: str


@dataclass
class Claim:
    claim_id: str
    text: str
    citations: list[Citation] = field(default_factory=list)


@dataclass
class ValidationResult:
    valid: bool
    errors: list[str] = field(default_factory=list)


@dataclass
class EvidenceRecord:
    evidence_id: str
    owner_id: str
    case_id: str | None
    filename: str
    mime_type: str
    size_bytes: int
    sha256: str
    status: str
    extracted_text: str | None
    incident_date: str | None
    created_at: str


def to_jsonable(value: Any) -> Any:
    if hasattr(value, "__dataclass_fields__"):
        return {key: to_jsonable(item) for key, item in asdict(value).items()}
    if isinstance(value, list):
        return [to_jsonable(item) for item in value]
    if isinstance(value, dict):
        return {key: to_jsonable(item) for key, item in value.items()}
    return value
