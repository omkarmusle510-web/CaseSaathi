"""Application service coordinating the local Zenom foundation."""

from __future__ import annotations

from typing import Any, Dict, List, Mapping, Optional, Sequence

from .citations import validate_answer
from .models import AnswerDraft, Citation, Claim, Chunk, NormalizedSource
from .normalize import normalize_payload
from .privacy import PrivacyError, PrivacyPolicy
from .providers import ProviderCapabilities
from .retrieval import DenseFixtureIndex, HybridRetriever, LexicalIndex
from .triage import triage_text


class ZenomService:
    """In-memory, local-only service with explicit provider capability states."""

    def __init__(self, policy: Optional[PrivacyPolicy] = None) -> None:
        self.policy = policy or PrivacyPolicy()
        self.lexical = LexicalIndex()
        self.dense = DenseFixtureIndex()
        self.retriever = HybridRetriever(self.lexical, self.dense)
        self.sources: Dict[str, NormalizedSource] = {}
        self.chunks: Dict[str, Chunk] = {}
        self.capability = ProviderCapabilities(outbound_network=self.policy.outbound_network)

    def health(self) -> Dict[str, Any]:
        return {
            "status": "ok",
            "storage": "in_memory",
            "raw_content_persisted": self.policy.persist_raw_content,
            "providers": self.capability.to_dict(),
        }

    def normalize(self, payload: Mapping[str, Any]) -> NormalizedSource:
        return normalize_payload(payload, self.policy)

    def ingest(self, payload: Mapping[str, Any]) -> NormalizedSource:
        source = self.normalize(payload)
        if source.status == "ready":
            if source.source_id not in self.sources and len(self.sources) >= self.policy.max_sources:
                raise PrivacyError("in-memory source limit reached; restart to clear the index")
            added_chunks = sum(chunk.chunk_id not in self.chunks for chunk in source.chunks)
            if len(self.chunks) + added_chunks > self.policy.max_chunks:
                raise PrivacyError("in-memory chunk limit reached; restart to clear the index")
            self.sources[source.source_id] = source
            self.chunks.update({chunk.chunk_id: chunk for chunk in source.chunks})
            self.retriever.add(source.chunks)
        return source

    def add_fixture_vector(self, chunk_id: str, vector: Sequence[float]) -> None:
        """Add a test/integration vector; never creates an embedding itself."""

        if chunk_id not in self.chunks:
            raise KeyError(f"unknown chunk: {chunk_id}")
        self.dense.add(chunk_id, vector)

    @staticmethod
    def _serialize_claim(claim: Claim) -> Dict[str, Any]:
        return {
            "claim_id": claim.claim_id,
            "text": claim.text,
            "citations": [
                {
                    "chunk_id": citation.chunk_id,
                    "content_hash": citation.content_hash,
                    "source_id": citation.source_id,
                    "source_hash": citation.source_hash,
                    "quote": citation.quote,
                    "start": citation.start,
                    "end": citation.end,
                }
                for citation in claim.citations
            ],
        }

    def query(
        self,
        query: str,
        top_k: int = 5,
        query_vector: Optional[Sequence[float]] = None,
        answer_draft: Optional[AnswerDraft] = None,
    ) -> Dict[str, Any]:
        self.policy.validate_text(query, "query")
        if not query.strip():
            raise PrivacyError("query must not be empty")
        if not isinstance(top_k, int) or isinstance(top_k, bool) or not 1 <= top_k <= 20:
            raise PrivacyError("top_k must be an integer from 1 to 20")

        triage = triage_text(query)
        response: Dict[str, Any] = {
            "triage": triage.to_dict(),
            "answer": {
                "mode": "evidence_only",
                "text": None,
                "claims": [],
                "citation_validation": None,
            },
            "evidence": [],
            "retrieval_status": "not_run",
            "warnings": [],
        }
        if not triage.provider_allowed:
            response["retrieval_status"] = "blocked_by_triage"
            response["warnings"].append("Retrieval and provider calls were blocked by safety triage.")
            return response

        results, retrieval_status = self.retriever.search(
            query, top_k=top_k, query_vector=query_vector
        )
        response["evidence"] = [result.to_dict() for result in results]
        response["retrieval_status"] = retrieval_status
        response["warnings"].append("No answer-generation provider is configured. Evidence is not legal or professional advice.")
        if query_vector is None or not self.dense.vectors:
            response["warnings"].append(
                "Dense retrieval is unavailable without stored vectors and a query vector; results are not semantic retrieval."
            )
        elif retrieval_status == "dense_fixture_vectors_only":
            response["warnings"].append(
                "Dense results use injected fixture vectors, not production embeddings."
            )
        elif retrieval_status == "hybrid_fixture_vectors":
            response["warnings"].append(
                "Hybrid dense scores use injected fixture vectors, not production embeddings."
            )
        if triage.requires_professional_review:
            response["warnings"].append(
                "Professional review may be required; evidence-only output is not professional advice."
            )

        if answer_draft is not None:
            evidence = [self.chunks[item.chunk.chunk_id] for item in results]
            validation = validate_answer(answer_draft, evidence, self.sources)
            response["answer"] = {
                "mode": "validated_provider_candidate" if validation.valid else "withheld_invalid_citations",
                "text": answer_draft.text if validation.valid else None,
                "claims": [self._serialize_claim(claim) for claim in answer_draft.claims] if validation.valid else [],
                "citation_validation": validation.to_dict(),
            }
        return response

    def validate_answer_payload(self, payload: Mapping[str, Any]) -> Dict[str, Any]:
        answer_obj = payload.get("answer")
        if not isinstance(answer_obj, Mapping):
            raise PrivacyError("answer must be an object")
        text = answer_obj.get("text", "")
        if not isinstance(text, str):
            raise PrivacyError("answer.text must be a string")
        self.policy.validate_text(text, "answer.text")
        claims: List[Claim] = []
        raw_claims = answer_obj.get("claims", [])
        if not isinstance(raw_claims, list):
            raise PrivacyError("answer.claims must be a list")
        for raw_claim in raw_claims:
            if not isinstance(raw_claim, Mapping):
                raise PrivacyError("each claim must be an object")
            for name in ("claim_id", "text"):
                if not isinstance(raw_claim.get(name), str):
                    raise PrivacyError("claim id and text must be strings")
            citations: List[Citation] = []
            raw_citations = raw_claim.get("citations", [])
            if not isinstance(raw_citations, list):
                raise PrivacyError("claim.citations must be a list")
            for raw_citation in raw_citations:
                if not isinstance(raw_citation, Mapping):
                    raise PrivacyError("each citation must be an object")
                for name in ("chunk_id", "content_hash", "quote", "source_id", "source_hash"):
                    if not isinstance(raw_citation.get(name), str):
                        raise PrivacyError("citation ids, hashes, and quote must be strings")
                citations.append(
                    Citation(
                        chunk_id=raw_citation.get("chunk_id", ""),
                        content_hash=raw_citation.get("content_hash", ""),
                        quote=raw_citation.get("quote", ""),
                        start=raw_citation.get("start", -1),
                        end=raw_citation.get("end", -1),
                        source_id=raw_citation.get("source_id", ""),
                        source_hash=raw_citation.get("source_hash", ""),
                    )
                )
            claims.append(
                Claim(
                    claim_id=raw_claim.get("claim_id", ""),
                    text=raw_claim.get("text", ""),
                    citations=citations,
                )
            )
        requested_ids = payload.get("chunk_ids")
        if requested_ids is None:
            evidence = list(self.chunks.values())
        else:
            if not isinstance(requested_ids, list) or not all(
                isinstance(item, str) for item in requested_ids
            ):
                raise PrivacyError("chunk_ids must be a list of strings")
            evidence = [self.chunks[item] for item in requested_ids if item in self.chunks]
        validation = validate_answer(AnswerDraft(text=text, claims=claims), evidence, self.sources)
        return {
            "answer": {
                "mode": "validated" if validation.valid else "withheld_invalid_citations",
                "text": text if validation.valid else None,
                "claims": [self._serialize_claim(claim) for claim in claims] if validation.valid else [],
            },
            "citation_validation": validation.to_dict(),
        }
