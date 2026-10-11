"""Strict structural citation validation for future generated answers."""

from __future__ import annotations

from typing import Dict, Iterable, List, Mapping

from .models import AnswerDraft, Citation, CitationValidation, Chunk, NormalizedSource
from .privacy import content_hash


def validate_citation(citation: Citation, evidence: Mapping[str, Chunk]) -> List[str]:
    errors: List[str] = []
    chunk = evidence.get(citation.chunk_id)
    if chunk is None:
        return [f"citation references unknown chunk: {citation.chunk_id}"]
    if citation.source_id != chunk.source_id:
        errors.append(f"source id mismatch for chunk: {citation.chunk_id}")
    if citation.source_hash != chunk.provenance.get("source_content_hash"):
        errors.append(f"source hash mismatch for chunk: {citation.chunk_id}")
    if content_hash(chunk.text) != chunk.content_hash:
        errors.append(f"stored chunk content hash is stale: {citation.chunk_id}")
    if citation.content_hash != chunk.content_hash:
        errors.append(f"content hash mismatch for chunk: {citation.chunk_id}")
    if type(citation.start) is not int or type(citation.end) is not int:
        errors.append(f"citation range must be integer offsets: {citation.chunk_id}")
        return errors
    if citation.start < 0 or citation.end <= citation.start or citation.end > len(chunk.text):
        errors.append(f"citation range is outside chunk bounds: {citation.chunk_id}")
    elif chunk.text[citation.start : citation.end] != citation.quote:
        errors.append(f"citation quote does not match chunk text: {citation.chunk_id}")
    if not citation.quote:
        errors.append(f"citation quote must not be empty: {citation.chunk_id}")
    return errors


def validate_answer(
    answer: AnswerDraft, evidence: Iterable[Chunk],
    sources: Mapping[str, NormalizedSource] | None = None,
) -> CitationValidation:
    evidence_by_id: Dict[str, Chunk] = {chunk.chunk_id: chunk for chunk in evidence}
    errors: List[str] = []
    validated_claim_ids: List[str] = []
    if answer.text and not answer.claims:
        errors.append("non-empty answer must contain structured claims")
    if answer.text != "\n".join(claim.text for claim in answer.claims):
        errors.append("answer text must equal the newline-joined structured claim texts")
    if sources is not None:
        for chunk in evidence_by_id.values():
            source = sources.get(chunk.source_id)
            if source is None:
                errors.append(f"stored source is missing: {chunk.source_id}")
                continue
            if content_hash(source.canonical_text) != source.content_hash:
                errors.append(f"stored source content hash is stale: {chunk.source_id}")
            if chunk.provenance.get("source_content_hash") != source.content_hash:
                errors.append(f"chunk source hash does not match source: {chunk.chunk_id}")
            start, end = chunk.location.get("start"), chunk.location.get("end")
            if type(start) is not int or type(end) is not int or source.canonical_text[start:end] != chunk.text:
                errors.append(f"chunk offsets do not match canonical source: {chunk.chunk_id}")
    seen_claim_ids = set()
    for claim in answer.claims:
        if not claim.claim_id.strip():
            errors.append("claim id must not be empty")
        if claim.claim_id in seen_claim_ids:
            errors.append(f"duplicate claim id: {claim.claim_id}")
        seen_claim_ids.add(claim.claim_id)
        if not claim.text.strip():
            errors.append(f"claim is empty: {claim.claim_id}")
        if not claim.citations:
            errors.append(f"claim has no citations: {claim.claim_id}")
            continue
        claim_errors: List[str] = []
        for citation in claim.citations:
            claim_errors.extend(validate_citation(citation, evidence_by_id))
        if claim_errors:
            errors.extend(claim_errors)
        else:
            validated_claim_ids.append(claim.claim_id)
    return CitationValidation(
        valid=not errors,
        errors=errors,
        validated_claim_ids=validated_claim_ids,
    )
