"""Citation and provenance validation independent of generation."""

from __future__ import annotations

from .schemas import Claim, RetrievedChunk, ValidationResult


def validate_claims(claims: list[Claim], retrieved: list[RetrievedChunk]) -> ValidationResult:
    by_id = {item.chunk.chunk_id: item.chunk for item in retrieved}
    errors: list[str] = []
    if not claims:
        return ValidationResult(False, ["No grounded claims were produced."])
    for claim in claims:
        if not claim.citations:
            errors.append(f"{claim.claim_id} has no citation.")
            continue
        for citation in claim.citations:
            chunk = by_id.get(citation.chunk_id)
            if chunk is None:
                errors.append(f"{claim.claim_id} cites a chunk that was not retrieved: {citation.chunk_id}.")
                continue
            if citation.source_id != chunk.source_id or citation.source_hash != chunk.source_hash:
                errors.append(f"{claim.claim_id} has mismatched source provenance for {citation.chunk_id}.")
            if citation.start < 0 or citation.end < citation.start or citation.end > len(chunk.text):
                errors.append(f"{claim.claim_id} has an invalid quote range for {citation.chunk_id}.")
            elif chunk.text[citation.start:citation.end] != citation.quote:
                errors.append(f"{claim.claim_id} quote does not match the retrieved chunk for {citation.chunk_id}.")
    return ValidationResult(not errors, errors)
