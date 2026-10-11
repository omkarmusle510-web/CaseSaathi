"""End-to-end safety-first normalization, retrieval, and grounded response."""

from __future__ import annotations

from .generator import extractive_answer
from .normalize import normalize_input
from .schemas import to_jsonable
from .triage import triage


class ZenomPipeline:
    def __init__(self, knowledge_base, contacts: list[dict], settings) -> None:
        self.knowledge_base = knowledge_base
        self.contacts = contacts
        self.settings = settings

    def answer(
        self,
        question: str,
        *,
        attachments: list[dict] | None = None,
        conversation_context: str = "",
        top_k: int = 5,
        filters: dict | None = None,
        query_vector: list[float] | None = None,
    ) -> dict:
        # Triage intentionally precedes parsing, retrieval, and generation.
        triage_result = triage(question)
        if triage_result["level"] == "urgent":
            return {
                "answer": triage_result["message"],
                "urgency_level": "urgent",
                "safety_guidance": triage_result["message"],
                "verified_contacts": self.contacts,
                "citations": [],
                "uncertainties": [],
                "follow_up_question": None,
                "limitations": triage_result["limitations"],
                "retrieval_metadata": {"skipped": True, "reason": "urgent_safety_first"},
                "triage": triage_result,
            }

        normalized = normalize_input(
            question,
            attachments,
            conversation_context=conversation_context,
            max_input_chars=self.settings.max_input_chars,
            max_file_bytes=self.settings.max_file_bytes,
        )
        retrieval = self.knowledge_base.retriever.search(
            normalized.combined_text,
            top_k=top_k,
            query_vector=query_vector,
            filters=filters,
        )
        warnings = list(normalized.warnings)
        if not retrieval.dense_available:
            warnings.append("Dense retrieval is unavailable because no query vector/provider was configured; this result uses lexical retrieval only.")
        if not retrieval.items:
            warnings.append("No approved legal source passage was retrieved. Zenom is abstaining rather than inventing a citation.")
        generated = extractive_answer(normalized.question, retrieval.items, self.settings.generator_mode)
        claims = generated.get("claims", [])
        citations = []
        for claim in claims:
            citations.extend(claim.citations)
        return {
            "answer": generated.get("answer"),
            "urgency_level": triage_result["level"],
            "safety_guidance": triage_result.get("message") if triage_result["level"] == "caution" else None,
            "verified_contacts": self.contacts if triage_result["level"] == "caution" else [],
            "citations": to_jsonable(citations),
            "uncertainties": normalized.uncertainties,
            "follow_up_question": "What country or jurisdiction applies, and what is the most recent event?" if not retrieval.items else None,
            "limitations": generated.get("limitations", []) + triage_result["limitations"],
            "retrieval_metadata": {
                **retrieval.diagnostics,
                "dense_available": retrieval.dense_available,
                "lexical_available": retrieval.lexical_available,
                "normalized_language": normalized.language,
                "observations": to_jsonable(normalized.observations),
                "warnings": warnings,
                "evidence": [
                    {
                        "chunk_id": item.chunk.chunk_id,
                        "source_id": item.chunk.source_id,
                        "source_title": item.chunk.source_title,
                        "url": item.chunk.canonical_url,
                        "section": item.chunk.section,
                        "text": item.chunk.text,
                        "lexical_score": item.lexical_score,
                        "dense_score": item.dense_score,
                        "hybrid_score": item.hybrid_score,
                    }
                    for item in retrieval.items
                ],
            },
            "triage": triage_result,
        }
