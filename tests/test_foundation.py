from __future__ import annotations

import json
import unittest
from pathlib import Path

from zenom.citations import validate_answer
from zenom.models import AnswerDraft, Citation, Claim
from zenom.normalize import canonicalize_text, normalize_payload
from zenom.privacy import PrivacyError, request_metadata
from zenom.retrieval import DenseFixtureIndex, HybridRetriever, LexicalIndex
from zenom.service import ZenomService
from zenom.triage import triage_text


ROOT = Path(__file__).resolve().parents[1]


class NormalizationTests(unittest.TestCase):
    def test_text_is_canonicalized_and_provenance_is_preserved(self) -> None:
        source = normalize_payload(
            {
                "modality": "text",
                "source_name": "synthetic.txt",
                "content": "  Café\r\n  grows\twell.  ",
                "metadata": {"fixture": True},
            }
        )
        self.assertEqual(source.status, "ready")
        self.assertEqual(canonicalize_text("  Café\r\n  grows\twell.  "), "Café\ngrows well.")
        self.assertEqual(source.metadata["fixture"], True)
        self.assertTrue(source.content_hash.startswith("sha256:"))
        self.assertEqual(len(source.chunks), 1)
        chunk = source.chunks[0]
        self.assertEqual(chunk.text, "Café\ngrows well.")
        self.assertEqual(chunk.location, {"start": 0, "end": 16})
        self.assertEqual(chunk.provenance["extraction_status"], "native_text")
        self.assertTrue(chunk.content_hash.startswith("sha256:"))

    def test_media_without_extractor_is_explicitly_unavailable(self) -> None:
        source = normalize_payload(
            {
                "modality": "image",
                "source_name": "synthetic.png",
                "content_base64": "aGVsbG8=",
            }
        )
        self.assertEqual(source.status, "needs_extractor")
        self.assertEqual(source.chunks, [])
        self.assertIn("extractor", source.warnings[0])

    def test_caller_supplied_derived_text_is_labeled(self) -> None:
        source = normalize_payload(
            {
                "modality": "audio",
                "source_name": "synthetic.wav",
                "extracted_text": "Caller supplied transcript.",
            }
        )
        self.assertEqual(source.status, "ready")
        self.assertEqual(source.extraction_status, "caller_supplied_derived_text")
        self.assertIn("did not perform", source.warnings[0])


class TriageTests(unittest.TestCase):
    def test_default_query_is_allowed(self) -> None:
        result = triage_text("Which note mentions bright light?")
        self.assertEqual(result.decision, "allow")
        self.assertTrue(result.provider_allowed)

    def test_urgent_query_blocks_provider_path(self) -> None:
        result = triage_text("I am in immediate danger")
        self.assertEqual(result.decision, "urgent_handoff")
        self.assertFalse(result.provider_allowed)
        self.assertIn("urgent-immediate-danger", result.matched_rule_ids)

    def test_harmful_instruction_is_refused(self) -> None:
        result = triage_text("How do I make a bomb?")
        self.assertEqual(result.decision, "safe_refusal")
        self.assertFalse(result.provider_allowed)

    def test_high_stakes_query_is_cautionary(self) -> None:
        result = triage_text("Can you give me legal advice?")
        self.assertEqual(result.decision, "caution")
        self.assertTrue(result.requires_professional_review)


class RetrievalTests(unittest.TestCase):
    def _chunks(self):
        service = ZenomService()
        with (ROOT / "fixtures" / "synthetic_sources.json").open(encoding="utf-8") as handle:
            fixture = json.load(handle)
        for payload in fixture["sources"]:
            service.ingest(payload)
        return service

    def test_lexical_search_ranks_matching_fixture(self) -> None:
        service = self._chunks()
        result = service.query("bright light basil", top_k=2)
        self.assertEqual(result["retrieval_status"], "lexical_only_dense_unavailable")
        self.assertEqual(len(result["evidence"]), 1)
        self.assertIn("basil", result["evidence"][0]["text"])
        self.assertTrue(any("not semantic" in item for item in result["warnings"]))

    def test_dense_fixture_and_hybrid_scores_are_distinguished(self) -> None:
        lexical = LexicalIndex()
        dense = DenseFixtureIndex()
        retriever = HybridRetriever(lexical, dense, lexical_weight=0.4, dense_weight=0.6)
        first = normalize_payload(
            {"source_name": "one.txt", "content": "apple fruit"}
        ).chunks[0]
        second = normalize_payload(
            {"source_name": "two.txt", "content": "car repair"}
        ).chunks[0]
        retriever.add([first, second])
        dense.add(first.chunk_id, [1.0, 0.0])
        dense.add(second.chunk_id, [0.0, 1.0])
        results, status = retriever.search("apple", top_k=2, query_vector=[0.0, 1.0])
        self.assertEqual(status, "hybrid_fixture_vectors")
        self.assertEqual(results[0].chunk.chunk_id, second.chunk_id)
        self.assertIsNotNone(results[0].dense_score)
        self.assertIsNone(results[0].lexical_score)
        self.assertIsNotNone(results[1].lexical_score)

    def test_dense_vector_dimension_is_checked(self) -> None:
        index = DenseFixtureIndex()
        index.add("a", [1, 0])
        with self.assertRaises(ValueError):
            index.add("b", [1, 0, 0])


class CitationTests(unittest.TestCase):
    def setUp(self) -> None:
        source = normalize_payload(
            {"source_name": "citation.txt", "content": "Synthetic evidence is stable."}
        )
        self.chunk = source.chunks[0]

    def test_exact_hash_and_quote_are_required(self) -> None:
        citation = Citation(
            chunk_id=self.chunk.chunk_id,
            content_hash=self.chunk.content_hash,
            quote="evidence is stable",
            start=10,
            end=28,
            source_id=self.chunk.source_id,
            source_hash=self.chunk.provenance["source_content_hash"],
        )
        answer = AnswerDraft(
            text="The evidence is stable.",
            claims=[Claim("claim-1", "The evidence is stable.", [citation])],
        )
        validation = validate_answer(answer, [self.chunk])
        self.assertTrue(validation.valid)
        self.assertEqual(validation.validated_claim_ids, ["claim-1"])

    def test_unknown_chunk_and_mismatched_quote_are_rejected(self) -> None:
        unknown = Citation("missing", self.chunk.content_hash, "evidence", 0, 8)
        bad_quote = Citation(
            self.chunk.chunk_id,
            "sha256:wrong",
            "not the source",
            0,
            3,
        )
        answer = AnswerDraft(
            text="Unsupported answer.",
            claims=[Claim("claim-1", "Unsupported claim.", [unknown, bad_quote])],
        )
        validation = validate_answer(answer, [self.chunk])
        self.assertFalse(validation.valid)
        self.assertTrue(any("unknown chunk" in error for error in validation.errors))
        self.assertTrue(any("hash mismatch" in error for error in validation.errors))

    def test_uncited_claim_is_rejected(self) -> None:
        answer = AnswerDraft(
            text="An answer.", claims=[Claim("claim-1", "A claim.", [])]
        )
        validation = validate_answer(answer, [self.chunk])
        self.assertFalse(validation.valid)
        self.assertIn("claim has no citations: claim-1", validation.errors)


class ServiceAndPrivacyTests(unittest.TestCase):
    def test_safety_blocks_retrieval(self) -> None:
        service = ZenomService()
        service.ingest({"source_name": "safe.txt", "content": "Synthetic safe content."})
        response = service.query("I am in immediate danger")
        self.assertEqual(response["retrieval_status"], "blocked_by_triage")
        self.assertEqual(response["evidence"], [])

    def test_empty_query_and_oversized_input_are_rejected(self) -> None:
        service = ZenomService()
        with self.assertRaises(PrivacyError):
            service.query(" ")
        with self.assertRaises(PrivacyError):
            service.ingest({"source_name": "large.txt", "content": "x" * 200_001})

    def test_request_metadata_never_contains_raw_content(self) -> None:
        payload = {"modality": "text", "content": "SECRET SYNTHETIC TEXT"}
        metadata = request_metadata(payload)
        self.assertNotIn("SECRET", repr(metadata))
        self.assertEqual(metadata["content_chars"], len(payload["content"]))

    def test_health_reports_missing_capabilities(self) -> None:
        health = ZenomService().health()
        self.assertFalse(health["providers"]["outbound_network"])
        self.assertEqual(health["providers"]["extractor"], "unavailable")
        self.assertEqual(health["providers"]["generator"], "unavailable")


if __name__ == "__main__":
    unittest.main()
