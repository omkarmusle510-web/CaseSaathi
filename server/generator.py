"""Safe generation adapters.

No model SDK or network client is bundled. The only enabled local mode is an
explicit extractive demonstration that repeats retrieved passages and cites
them. Production model adapters should implement the same Claim contract and
remain behind authentication, rate limits, and data-processing controls.
"""

from __future__ import annotations

from .citations import validate_claims
from .schemas import Claim, Citation, RetrievedChunk


def extractive_answer(question: str, retrieved: list[RetrievedChunk], mode: str) -> dict:
    if mode != "extractive":
        return {
            "mode": "abstain",
            "answer": None,
            "claims": [],
            "citation_validation": {"valid": False, "errors": ["No answer-generation provider is configured."]},
            "limitations": ["Zenom has not been configured with an answer-generation provider. Retrieved passages are shown as evidence only."],
        }
    approved = [item for item in retrieved if item.chunk.approved]
    if not approved:
        return {
            "mode": "abstain",
            "answer": None,
            "claims": [],
            "citation_validation": {"valid": False, "errors": ["No approved source passages support an answer."]},
            "limitations": ["Zenom could not find an approved source passage that supports a grounded response."],
        }
    claims: list[Claim] = []
    for index, item in enumerate(approved[:3], start=1):
        quote = item.chunk.text[:600]
        claims.append(Claim(
            claim_id=f"claim_{index}",
            text=f"The retrieved source passage states: “{quote}”",
            citations=[Citation(
                chunk_id=item.chunk.chunk_id,
                source_id=item.chunk.source_id,
                source_title=item.chunk.source_title,
                url=item.chunk.canonical_url,
                section=item.chunk.section,
                quote=quote,
                start=0,
                end=len(quote),
                source_hash=item.chunk.source_hash,
            )],
        ))
    validation = validate_claims(claims, retrieved)
    if not validation.valid:
        return {
            "mode": "abstain",
            "answer": None,
            "claims": [],
            "citation_validation": {"valid": False, "errors": validation.errors},
            "limitations": ["The citation validator rejected the generated response; no unsupported answer was shown."],
        }
    answer = (
        "I found the following source passages relevant to your question. "
        "This evidence-only demonstration does not determine whether a law applies to your situation. "
        "Please review the source and seek qualified legal help for a decision.\n\n"
        + "\n\n".join(claim.text for claim in claims)
    )
    return {
        "mode": "extractive_demo",
        "answer": answer,
        "claims": claims,
        "citation_validation": {"valid": True, "errors": []},
        "limitations": ["This is an extractive local demonstration, not legal advice or a legal determination."],
    }
