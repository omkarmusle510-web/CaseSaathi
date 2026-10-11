"""Small, serializable domain models used by the local Zenom service."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional


@dataclass
class Chunk:
    chunk_id: str
    source_id: str
    text: str
    content_hash: str
    location: Dict[str, Any]
    provenance: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "chunk_id": self.chunk_id,
            "source_id": self.source_id,
            "text": self.text,
            "content_hash": self.content_hash,
            "location": self.location,
            "provenance": self.provenance,
        }


@dataclass
class NormalizedSource:
    source_id: str
    modality: str
    status: str
    source_name: str
    content_hash: Optional[str]
    chunks: List[Chunk] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)
    metadata: Dict[str, Any] = field(default_factory=dict)
    extraction_status: str = "native_text"
    canonical_text: str = field(default="", repr=False)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "source_id": self.source_id,
            "modality": self.modality,
            "status": self.status,
            "source_name": self.source_name,
            "content_hash": self.content_hash,
            "chunks": [chunk.to_dict() for chunk in self.chunks],
            "warnings": list(self.warnings),
            "metadata": dict(self.metadata),
            "extraction_status": self.extraction_status,
        }


@dataclass
class TriageResult:
    decision: str
    category: Optional[str]
    matched_rule_ids: List[str]
    provider_allowed: bool
    user_message: Optional[str]
    requires_professional_review: bool = False

    def to_dict(self) -> Dict[str, Any]:
        return {
            "decision": self.decision,
            "category": self.category,
            "matched_rule_ids": list(self.matched_rule_ids),
            "provider_allowed": self.provider_allowed,
            "user_message": self.user_message,
            "requires_professional_review": self.requires_professional_review,
        }


@dataclass
class RetrievalResult:
    chunk: Chunk
    lexical_score: Optional[float]
    dense_score: Optional[float]
    hybrid_score: float
    lexical_rank: Optional[int] = None
    dense_rank: Optional[int] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "chunk_id": self.chunk.chunk_id,
            "source_id": self.chunk.source_id,
            "text": self.chunk.text,
            "location": self.chunk.location,
            "provenance": self.chunk.provenance,
            "content_hash": self.chunk.content_hash,
            "lexical_score": self.lexical_score,
            "dense_score": self.dense_score,
            "hybrid_score": self.hybrid_score,
            "lexical_rank": self.lexical_rank,
            "dense_rank": self.dense_rank,
        }


@dataclass
class Citation:
    chunk_id: str
    content_hash: str
    quote: str
    start: int
    end: int
    source_id: str = ""
    source_hash: str = ""


@dataclass
class Claim:
    claim_id: str
    text: str
    citations: List[Citation] = field(default_factory=list)


@dataclass
class AnswerDraft:
    text: str
    claims: List[Claim] = field(default_factory=list)


@dataclass
class CitationValidation:
    valid: bool
    errors: List[str] = field(default_factory=list)
    validated_claim_ids: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "valid": self.valid,
            "errors": list(self.errors),
            "validated_claim_ids": list(self.validated_claim_ids),
        }
