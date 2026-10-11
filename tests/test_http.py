"""Real localhost HTTP flow tests with synthetic input and ephemeral servers."""

from __future__ import annotations

import http.client
import json
import threading
import unittest
from unittest.mock import patch

from zenom.api import create_server
from zenom.models import AnswerDraft, Citation, Claim
from zenom.normalize import normalize_payload
from zenom.privacy import PrivacyError, PrivacyPolicy
from zenom.service import ZenomService


class HTTPTests(unittest.TestCase):
    def setUp(self):
        self.server = create_server(port=0)
        self.port = self.server.server_port
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def request(self, method, path, payload=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        body = json.dumps(payload) if payload is not None else None
        request_headers = {"Content-Type": "application/json"}
        request_headers.update(headers or {})
        connection.request(method, path, body=body, headers=request_headers)
        response = connection.getresponse()
        data = response.read()
        result = (response.status, data, dict(response.getheaders()))
        connection.close()
        return result

    def ingest(self):
        status, body, _ = self.request("POST", "/v1/sources", {
            "source_name": "synthetic-http.txt", "modality": "text", "content": "Synthetic basil grows in bright light."
        })
        self.assertEqual(status, 200)
        return json.loads(body)

    def test_health_and_static_assets_are_served(self):
        status, body, headers = self.request("GET", "/health")
        self.assertEqual(status, 200)
        self.assertFalse(json.loads(body)["providers"]["outbound_network"])
        self.assertIn("no-store", headers["Cache-Control"])
        for route, marker in (("/", b"Zenom"), ("/app.js", b"textContent"), ("/styles.css", b":root")):
            status, body, headers = self.request("GET", route)
            self.assertEqual(status, 200)
            self.assertIn(marker, body)
            self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])

    def test_ingestion_query_dense_fixture_and_citation_flow(self):
        source = self.ingest()
        chunk = source["chunks"][0]
        status, body, _ = self.request("POST", "/v1/query", {"query": "basil light"})
        response = json.loads(body)
        self.assertEqual(status, 200)
        self.assertEqual(response["answer"]["mode"], "evidence_only")
        self.assertEqual(response["evidence"][0]["chunk_id"], chunk["chunk_id"])
        status, _, _ = self.request("POST", "/v1/fixture-vectors", {
            "chunk_id": chunk["chunk_id"], "vector": [1, 0], "synthetic_fixture": True
        })
        self.assertEqual(status, 200)
        status, body, _ = self.request("POST", "/v1/query", {"query": "basil", "query_vector": [1, 0]})
        self.assertEqual(json.loads(body)["retrieval_status"], "hybrid_fixture_vectors")
        candidate = {
            "answer": {"text": "Synthetic basil grows in bright light.", "claims": [{
                "claim_id": "fixture-claim", "text": "Synthetic basil grows in bright light.", "citations": [{
                    "chunk_id": chunk["chunk_id"], "source_id": chunk["source_id"],
                    "source_hash": source["content_hash"], "content_hash": chunk["content_hash"],
                    "quote": chunk["text"], "start": 0, "end": len(chunk["text"])
                }]
            }]}, "chunk_ids": [chunk["chunk_id"]]
        }
        status, body, _ = self.request("POST", "/v1/citations/validate", candidate)
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(body)["citation_validation"]["valid"])
        candidate["answer"]["claims"][0]["citations"][0]["quote"] = "invented quote"
        status, body, _ = self.request("POST", "/v1/citations/validate", candidate)
        response = json.loads(body)
        self.assertFalse(response["citation_validation"]["valid"])
        self.assertIsNone(response["answer"]["text"])
        self.assertEqual(response["answer"]["claims"], [])

    def test_triage_and_unavailable_extraction(self):
        status, body, _ = self.request("POST", "/v1/query", {"query": "I am in immediate danger"})
        self.assertEqual(json.loads(body)["retrieval_status"], "blocked_by_triage")
        for modality in ("image", "audio", "pdf", "document"):
            status, body, _ = self.request("POST", "/v1/normalize", {"modality": modality, "source_name": "synthetic.bin"})
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(body)["status"], "needs_extractor")
            self.assertEqual(json.loads(body)["chunks"], [])

    def test_invalid_inputs_are_json_errors(self):
        for route, payload in (
            ("/v1/sources", {"content": ""}),
            ("/v1/sources", {"content": "synthetic", "metadata": 7}),
            ("/v1/sources", {"content": "synthetic", "source_name": "unsafe.docm"}),
            ("/v1/query", {"query": "basil", "top_k": True}),
            ("/v1/query", {"query": "basil", "query_vector": ["secret"]}),
            ("/v1/query", {"query": "basil", "query_vector": [float("nan")]}),
            ("/v1/citations/validate", {"answer": {"claims": [{"text": None}]}}),
            ("/v1/fixture-vectors", {"synthetic_fixture": False}),
        ):
            status, body, _ = self.request("POST", route, payload)
            self.assertEqual(status, 400, (route, body))
            self.assertIn("error", json.loads(body))

    def test_cross_origin_and_foreign_host_are_rejected(self):
        status, _, _ = self.request("GET", "/health", headers={"Host": "foreign.example"})
        self.assertEqual(status, 403)
        status, _, _ = self.request("POST", "/v1/query", {"query": "basil"}, {"Origin": "https://foreign.example"})
        self.assertEqual(status, 400)

    def test_logs_do_not_include_raw_payload_or_url_query(self):
        with self.assertLogs("zenom.api", level="DEBUG") as logs:
            status, _, _ = self.request("POST", "/v1/sources?private=SYNTHETIC_SECRET", {
                "content": "SYNTHETIC_SECRET", "source_name": "private-name.txt"
            })
        self.assertEqual(status, 200)
        logged = "\n".join(logs.output)
        self.assertNotIn("SYNTHETIC_SECRET", logged)
        self.assertNotIn("private-name", logged)


class BoundaryTests(unittest.TestCase):
    def test_no_outbound_socket_needed_for_service(self):
        with patch("socket.socket", side_effect=AssertionError("outbound access attempted")):
            service = ZenomService()
            service.ingest({"content": "Synthetic basil note."})
            self.assertEqual(service.query("basil")["answer"]["mode"], "evidence_only")

    def test_canonical_chunk_offsets_hashes_and_ids_are_stable(self):
        payload = {"source_name": "synthetic-long.txt", "content": "Ｂasil\tand soil.\r\n" * 200}
        source = normalize_payload(payload)
        again = normalize_payload(payload)
        self.assertEqual(source.to_dict(), again.to_dict())
        self.assertGreater(len(source.chunks), 1)
        for chunk in source.chunks:
            self.assertEqual(source.canonical_text[chunk.location["start"]:chunk.location["end"]], chunk.text)

    def test_source_and_chunk_mutation_invalidates_candidate(self):
        service = ZenomService()
        source = service.ingest({"content": "Synthetic evidence."})
        chunk = source.chunks[0]
        citation = Citation(chunk.chunk_id, chunk.content_hash, chunk.text, 0, len(chunk.text), source.source_id, source.content_hash)
        answer = AnswerDraft("Synthetic evidence.", [Claim("fixture", "Synthetic evidence.", [citation])])
        self.assertEqual(service.query("evidence", answer_draft=answer)["answer"]["mode"], "validated_provider_candidate")
        source.canonical_text = "Altered source."
        response = service.query("evidence", answer_draft=answer)
        self.assertEqual(response["answer"]["mode"], "withheld_invalid_citations")
        self.assertIsNone(response["answer"]["text"])
        self.assertEqual(response["answer"]["claims"], [])

    def test_source_memory_limit_and_loopback_bind(self):
        service = ZenomService(PrivacyPolicy(max_sources=1))
        service.ingest({"content": "One synthetic source."})
        with self.assertRaises(PrivacyError):
            service.ingest({"content": "Another synthetic source."})
        with self.assertRaises(ValueError):
            create_server("0.0.0.0", port=0)


if __name__ == "__main__":
    unittest.main()
