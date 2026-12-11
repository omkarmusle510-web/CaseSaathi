from __future__ import annotations

import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image, ImageDraw

from scripts import ingest_knowledge as ingest


def _make_sample_catalog_item(**overrides: object) -> dict[str, object]:
    item: dict[str, object] = {
        "key": "sample-act-2025",
        "title": "Sample Cyber Protection Act, 2025",
        "short_title": "Sample Act 2025",
        "publisher": "Ministry of Electronics and Information Technology, Government of India",
        "authority_name": "MeitY",
        "source_url": "https://www.meity.gov.in/sample-act-2025.pdf",
        "canonical_url": "https://www.meity.gov.in/sample-act-2025.pdf",
        "document_type": "legislation",
        "source_tier": "curated_official",
        "jurisdiction": "India",
        "territorial_scope": "All India",
        "language": "en",
        "version": "1.0",
        "act_number": "Act No. 10 of 2025",
        "notification_number": None,
        "enactment_date": "2025-01-15",
        "publication_date": "2025-01-16",
        "effective_from": "2025-02-01",
        "effective_to": None,
        "commencement_status": "in_force",
        "audience_scope": "general_public",
        "expected_terms": ["SAMPLE CYBER PROTECTION ACT"],
        "source_kind": "pdf",
        "resolver": None,
        "supersedes": [],
        "related_documents": [],
        "review_status": "verified",
        "provision_overrides": [],
        "metadata": {},
    }
    item.update(overrides)
    return item


def _make_image_pdf_bytes(text: str) -> bytes:
    img = Image.new("RGB", (700, 180), "white")
    draw = ImageDraw.Draw(img)
    draw.text((20, 40), text, fill="black")
    buf = io.BytesIO()
    img.save(buf, format="PDF")
    return buf.getvalue()


class CatalogSchemaTests(unittest.TestCase):
    def test_repo_catalog_validates_against_schema(self) -> None:
        specs, summary = ingest.load_catalog(verify_workspace_files=True)
        self.assertTrue(summary["valid"])
        self.assertGreaterEqual(len(specs), 16)
        keys = {spec.key for spec in specs}
        self.assertIn("bns-2023", keys)
        self.assertIn("dpdp-act-2023", keys)
        self.assertIn("evidence-preservation", keys)
        self.assertEqual(summary["warnings"], [])

    def test_invalid_catalog_entries_are_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cat_path = Path(tmp) / "catalog.json"

            # Duplicate keys + inverted effective dates + non-https URL + bad internal guidance
            bad_items = [
                _make_sample_catalog_item(key="dup-key", effective_from="2025-05-01", effective_to="2025-01-01"),
                _make_sample_catalog_item(key="dup-key", source_url="http://insecure.gov.in/doc.pdf", canonical_url="http://insecure.gov.in/doc.pdf"),
                _make_sample_catalog_item(
                    key="bad-internal",
                    source_url="https://example.org/doc.md",
                    canonical_url="https://example.org/doc.md",
                    source_tier="internal_guidance",
                    document_type="zenom_guidance",
                    source_kind="markdown",
                    commencement_status="in_force",
                    supersedes=["bad-internal"],
                ),
            ]
            cat_path.write_text(json.dumps(bad_items), encoding="utf-8")
            with self.assertRaises(ingest.CatalogValidationError) as ctx:
                ingest.load_catalog(catalog_path=cat_path, schema_path=ingest.CATALOG_SCHEMA_PATH)
            joined = "\n".join(ctx.exception.errors)
            self.assertIn("https://", joined)

            # Invalid calendar date rejected even when pattern matches YYYY-MM-DD
            bad_date_item = [_make_sample_catalog_item(publication_date="2025-02-30")]
            cat_path.write_text(json.dumps(bad_date_item), encoding="utf-8")
            with self.assertRaises(ingest.CatalogValidationError) as ctx2:
                ingest.load_catalog(catalog_path=cat_path, schema_path=ingest.CATALOG_SCHEMA_PATH)
            self.assertIn("invalid ISO calendar date", "\n".join(ctx2.exception.errors))

    def test_url_canonicalization_strips_tracking_and_fragments(self) -> None:
        url = "HTTPS://WWW.MeitY.Gov.In:443//writereaddata/files/DPDP.pdf?utm_source=test&pageTitle=DPDP#page=2"
        self.assertEqual(
            ingest.canonicalize_url(url),
            "https://www.meity.gov.in/writereaddata/files/DPDP.pdf?pageTitle=DPDP",
        )
        self.assertEqual(
            ingest.canonicalize_url("workspace://knowledge//guidance/evidence-preservation.md"),
            "workspace://knowledge/guidance/evidence-preservation.md",
        )
        with self.assertRaises(ValueError):
            ingest.canonicalize_url("http://www.meity.gov.in/doc.pdf")


class PdfOcrAndHtmlExtractionTests(unittest.TestCase):
    def test_pypdfium2_extracts_image_pdf_and_triggers_page_level_ocr_only_on_unusable_pages(self) -> None:
        spec = ingest.SourceSpec.from_dict(_make_sample_catalog_item())
        pdf_bytes = _make_image_pdf_bytes("Section 66E Information Technology Act")
        rendered_pages: list[int] = []

        # Simulate a 2-page PDF where page 1 has rich native text and page 2 is scanned/empty
        fake_native = [
            {"page": 1, "text": "CHAPTER XI\n66E. Punishment for violation of privacy.—Whoever intentionally captures or publishes private images without consent."},
            {"page": 2, "text": ""},
        ]

        def fake_render(body: bytes, page_num: int) -> object:
            rendered_pages.append(page_num)
            return Image.new("RGB", (100, 40), "white")

        def fake_ocr(image: object) -> tuple[str, float]:
            return "Explanation.—For the purposes of this section, publish means making an image available electronically to any person.", 0.91

        with patch.object(ingest, "_extract_native_pages_pypdfium2", return_value=fake_native):
            pages, canonical, warnings, count, ocr_meta = ingest.extract_pdf(
                spec,
                pdf_bytes,
                pdf_backend="pypdfium2",
                render_page_fn=fake_render,
                ocr_fn=fake_ocr,
            )

        self.assertEqual(count, 2)
        self.assertEqual(rendered_pages, [2])  # Page 1 was NOT OCR'd
        self.assertEqual(ocr_meta["backend"], "pypdfium2")
        self.assertEqual(ocr_meta["ocr_status"], "ocr_applied")
        self.assertFalse(ocr_meta["needs_manual_review"])
        self.assertEqual(ocr_meta["ocr_pages"], [2])
        self.assertEqual(pages[0]["extraction_method"], "native")
        self.assertIsNone(pages[0]["ocr_confidence"])
        self.assertEqual(pages[1]["extraction_method"], "ocr")
        self.assertAlmostEqual(pages[1]["ocr_confidence"], 0.91)
        self.assertIn("[Page 1]", canonical)
        self.assertIn("[Page 2]", canonical)
        self.assertEqual(warnings, [])

    def test_real_pypdfium2_and_tesseract_ocr_fallback_on_image_pdf(self) -> None:
        if ingest.resolve_tesseract_cmd() is None:
            self.skipTest("tesseract binary not available")
        spec = ingest.SourceSpec.from_dict(_make_sample_catalog_item())
        pdf_bytes = _make_image_pdf_bytes("Section 66E Information Technology Act 2000 Violation of Privacy")
        pages, canonical, warnings, count, ocr_meta = ingest.extract_pdf(spec, pdf_bytes, pdf_backend="pypdfium2")
        self.assertEqual(count, 1)
        self.assertEqual(ocr_meta["ocr_pages"], [1])
        self.assertIn(ocr_meta["ocr_status"], {"ocr_applied", "ocr_low_confidence"})
        self.assertIn("66E", canonical)
        self.assertIsNotNone(pages[0]["ocr_confidence"])

    def test_garbled_native_text_triggers_ocr_and_low_confidence_blocks_indexing(self) -> None:
        spec = ingest.SourceSpec.from_dict(_make_sample_catalog_item(expected_terms=["INFORMATION TECHNOLOGY"]))
        fake_native = [
            {"page": 1, "text": "(cid:12)(cid:14)(cid:15)(cid:19) \ufffd\ufffd\ufffd\ufffd garbled font stream"},
        ]

        def fake_low_conf_ocr(image: object) -> tuple[str, float]:
            return "Information Technology Act scanned illegible section text with low quality", 0.42

        with patch.object(ingest, "_extract_native_pages_pypdf", return_value=fake_native):
            pages, canonical, warnings, count, ocr_meta = ingest.extract_pdf(
                spec,
                b"%PDF-1.4 fake",
                pdf_backend="pypdf",
                render_page_fn=lambda b, p: object(),
                ocr_fn=fake_low_conf_ocr,
            )

        self.assertEqual(count, 1)
        self.assertEqual(ocr_meta["ocr_status"], "ocr_low_confidence")
        self.assertTrue(ocr_meta["needs_manual_review"])
        self.assertTrue(pages[0]["needs_manual_review"])
        self.assertTrue(any("manual review" in w for w in warnings))

        ver_status, rev_status, ver_warnings = ingest.verify_source(spec, b"%PDF-1.4 fake", "application/pdf", canonical, ocr_meta=ocr_meta)
        self.assertEqual(ver_status, "needs_review")
        self.assertEqual(rev_status, "needs_manual_review")

        chunks = ingest.build_chunks(spec, pages, "abc" * 20 + "abcd", ocr_meta=ocr_meta)
        self.assertTrue(chunks[0].needs_manual_review)
        doc_row = ingest.build_document_row(spec, {
            "verification_status": ver_status,
            "review_status": rev_status,
            "ocr_status": ocr_meta["ocr_status"],
            "file_checksum": "a" * 64,
            "extraction_status": "ocr_low_confidence",
            "page_count": 1,
        })
        cfg = ingest.EmbeddingConfig("nvidia", "nvidia/nemotron-3.5-embed-1b", 2048, "k", "https://example.com", 2)
        chunks[0].embedding = [0.1] * 2048
        chunks[0].embedding_model = cfg.model
        with self.assertRaisesRegex(RuntimeError, "refusing to index"):
            ingest.index_document(spec, doc_row, chunks, "https://example.supabase.co", "service-key", cfg)

    def test_html_extraction_preserves_headings(self) -> None:
        spec = ingest.SourceSpec.from_dict(_make_sample_catalog_item(source_kind="html", document_type="faq"))
        html = b"<html><body><nav>Menu</nav><main><h1>Cyber Crime FAQs</h1><p>Dial 1930 for financial fraud.</p></main></body></html>"
        pages, canonical, warnings, page_count, ocr_meta = ingest.extract_html(spec, html)
        self.assertEqual(page_count, 0)
        self.assertEqual(ocr_meta["ocr_status"], "not_required")
        self.assertIn("## Cyber Crime FAQs", canonical)
        self.assertIn("Dial 1930", canonical)
        self.assertNotIn("Menu", canonical)


class ProvisionParsingAndPhasedCommencementTests(unittest.TestCase):
    def test_parse_statutory_structure_proviso_explanation_and_parent_links(self) -> None:
        spec = ingest.SourceSpec.from_dict(_make_sample_catalog_item(key="bns-2023"))
        pages = [
            {
                "page": 12,
                "text": (
                    "CHAPTER V\n"
                    "OF OFFENCES AGAINST WOMAN AND CHILD\n"
                    "77. Voyeurism.—Whoever watches or captures the image of a woman engaging in a private act shall be punished.\n"
                    "Provided that on a second conviction, imprisonment shall not be less than three years.\n"
                    "Explanation 1.—For the purposes of this section, private act includes an act carried out in privacy.\n"
                    "Explanation 2.—Where the victim consents to capture but not dissemination, dissemination is an offence.\n"
                    "78. Stalking.—(1) Any man who follows a woman and contacts her repeatedly commits stalking.\n"
                    "(2) Whoever commits the offence of stalking shall be punished with imprisonment."
                ),
            }
        ]
        provisions = ingest.parse_legal_provisions(spec, pages)
        by_key = {p.provision_key: p for p in provisions}

        sec77 = by_key["bns-2023:section:77::"]
        self.assertEqual(sec77.chapter_number, "Chapter V")
        self.assertEqual(sec77.heading, "Voyeurism")
        self.assertIn("second conviction", sec77.proviso_text or "")
        self.assertIn("Explanation 1", sec77.explanation_text or "")
        self.assertIn("Explanation 2", sec77.explanation_text or "")
        self.assertEqual(sec77.page_start, 12)

        sec78 = by_key["bns-2023:section:78::"]
        sec78_1 = by_key["bns-2023:subsection:78:1:"]
        sec78_2 = by_key["bns-2023:subsection:78:2:"]
        self.assertEqual(sec78_1.parent_provision_key, sec78.provision_key)
        self.assertEqual(sec78_2.parent_provision_key, sec78.provision_key)
        self.assertEqual(sec78_1.effective_from, "2025-02-01")

    def test_dpdp_phased_commencement_never_infers_effective_date_from_publication_date(self) -> None:
        dpdp_spec = ingest.SourceSpec.from_dict(
            _make_sample_catalog_item(
                key="dpdp-act-2023",
                title="Digital Personal Data Protection Act, 2023",
                publication_date="2023-08-11",
                effective_from=None,
                commencement_status="partially_commenced",
                provision_overrides=[
                    {
                        "provision_type": "section",
                        "provision_number": "2",
                        "effective_from": "2025-11-13",
                        "commencement_status": "in_force",
                        "commencement_notification": "S.O. 5218(E)",
                    },
                    {
                        "provision_type": "section",
                        "provision_number": "6",
                        "effective_from": "2027-05-13",
                        "commencement_status": "future_commencement",
                        "commencement_notification": "S.O. 5218(E)",
                    },
                ],
            )
        )
        pages = [
            {
                "page": 1,
                "text": (
                    "2. Definitions.—In this Act, unless the context otherwise requires, Data Principal means the individual.\n"
                    "6. Consent.—(1) The consent given by the Data Principal shall be free, specific, informed, unconditional and unambiguous.\n"
                    "9. Processing of personal data of children.—The Data Fiduciary shall obtain verifiable consent of the parent."
                ),
            }
        ]
        provisions = ingest.parse_legal_provisions(dpdp_spec, pages)
        by_key = {p.provision_key: p for p in provisions}

        sec2 = by_key["dpdp-act-2023:section:2::"]
        self.assertEqual(sec2.effective_from, "2025-11-13")
        self.assertEqual(sec2.commencement_status, "in_force")
        self.assertEqual(sec2.commencement_notification, "S.O. 5218(E)")

        sec6 = by_key["dpdp-act-2023:section:6::"]
        sec6_1 = by_key["dpdp-act-2023:subsection:6:1:"]
        self.assertEqual(sec6.effective_from, "2027-05-13")
        self.assertEqual(sec6.commencement_status, "future_commencement")
        self.assertEqual(sec6_1.commencement_status, "future_commencement")

        # Section 9 has no override: must remain future_commencement with effective_from=None (never 2023-08-11!)
        sec9 = by_key["dpdp-act-2023:section:9::"]
        self.assertIsNone(sec9.effective_from)
        self.assertEqual(sec9.commencement_status, "future_commencement")

    def test_parse_commencement_schedule_expands_ranges(self) -> None:
        text = (
            "S.O. 5218(E).—In exercise of the powers conferred by sub-section (2) of section 1, "
            "sections 1, 2, 18 to 20 shall come into force on 13th November, 2025, and "
            "sections 4 and 6 shall come into force on 13th May, 2027."
        )
        sched = ingest.parse_commencement_schedule(text)
        mapped = {item["provision_number"]: item["effective_from"] for item in sched}
        self.assertEqual(mapped["1"], "2025-11-13")
        self.assertEqual(mapped["18"], "2025-11-13")
        self.assertEqual(mapped["19"], "2025-11-13")
        self.assertEqual(mapped["20"], "2025-11-13")
        self.assertEqual(mapped["4"], "2027-05-13")
        self.assertEqual(mapped["6"], "2027-05-13")


class LegalChunkingAndIdempotentIndexingTests(unittest.TestCase):
    def test_legal_chunking_keeps_provisos_intact_and_is_deterministic(self) -> None:
        spec = ingest.SourceSpec.from_dict(_make_sample_catalog_item(key="it-act-2000"))
        filler = " ".join(["word"] * 300)
        pages = [
            {
                "page": 5,
                "text": (
                    f"79. Exemption from liability of intermediary.—(1) Notwithstanding anything contained in any law, an intermediary shall not be liable. {filler}\n"
                    f"(2) The provisions of sub-section (1) shall apply if the function is limited to providing access. {filler}\n"
                    "Provided that nothing in this sub-section shall apply if the intermediary has conspired or abetted."
                ),
            }
        ]
        provisions = ingest.parse_legal_provisions(spec, pages)
        chunks_a = ingest.build_chunks(spec, pages, "f" * 64, provisions=provisions)
        chunks_b = ingest.build_chunks(spec, pages, "f" * 64, provisions=provisions)

        self.assertEqual([c.chunk_id for c in chunks_a], [c.chunk_id for c in chunks_b])
        self.assertEqual([c.content_hash for c in chunks_a], [c.content_hash for c in chunks_b])
        self.assertGreaterEqual(len(chunks_a), 2)
        proviso_chunks = [c for c in chunks_a if "conspired or abetted" in c.content]
        self.assertEqual(len(proviso_chunks), 1)
        self.assertTrue(proviso_chunks[0].has_proviso)
        self.assertEqual(proviso_chunks[0].section_ref, "Section 79")
        self.assertEqual(proviso_chunks[0].metadata["chunking_version"], "legal-aware-provisions-v2")

    def test_index_document_upserts_provisions_supersedes_without_delete_and_reports_partial_failure(self) -> None:
        spec = ingest.SourceSpec.from_dict(_make_sample_catalog_item(key="it-rules-2026", supersedes=["it-rules-2021"]))
        pages = [{"page": 1, "text": "3. Due diligence.—(1) An intermediary shall observe due diligence."}]
        provisions = ingest.parse_legal_provisions(spec, pages)
        chunks = ingest.build_chunks(spec, pages, "a" * 64, provisions=provisions)
        cfg = ingest.EmbeddingConfig("nvidia", "nvidia/nemotron-3.5-embed-1b", 2048, "k", "https://example.com", 2)
        for chunk in chunks:
            chunk.embedding = [0.25] * 2048
            chunk.embedding_model = cfg.model

        calls: list[tuple[str, str, str]] = []
        doc_row = ingest.build_document_row(spec, {
            "verification_status": "verified_official",
            "review_status": "verified",
            "ocr_status": "native_complete",
            "file_checksum": "a" * 64,
            "extraction_status": "native_text",
            "page_count": 1,
        })

        def fake_rest(method: str, url: str, key: str, payload: object, query: str = "") -> object:
            calls.append((method, url.split("/rest/v1/")[-1], query))
            if method == "DELETE":
                raise AssertionError("DELETE must never be called on legal documents")
            if url.endswith("/knowledge_documents") and method == "POST":
                return [{"id": "doc-uuid-1"}]
            if url.endswith("/legal_provisions") and method == "GET":
                return []
            if url.endswith("/legal_provisions") and method == "POST":
                assert isinstance(payload, list)
                return [{"id": f"prov-uuid-{i}"} for i, _ in enumerate(payload)]
            if url.endswith("/knowledge_chunks") and method == "POST":
                assert isinstance(payload, list)
                assert payload[0]["provision_id"] == "prov-uuid-0"
                return [{"chunk_id": row["chunk_id"]} for row in payload]
            if url.endswith("/knowledge_documents") and method == "GET":
                return [{"id": "old-doc-uuid", "canonical_key": "it-rules-2021", "commencement_status": "in_force"}]
            return []

        ok, doc_id = ingest.index_document(
            spec,
            doc_row,
            chunks,
            "https://example.supabase.co",
            "service-key",
            cfg,
            provisions=provisions,
            rest_fn=fake_rest,
        )
        self.assertTrue(ok)
        self.assertEqual(doc_id, "doc-uuid-1")
        self.assertFalse(any(m == "DELETE" for m, _, _ in calls))
        # Verify old superseded version was patched inactive instead of deleted, and new doc marked indexed last
        patch_calls = [(t, q) for m, t, q in calls if m == "PATCH"]
        self.assertIn(("knowledge_documents", "?id=eq.old-doc-uuid"), patch_calls)
        self.assertEqual(patch_calls[-1], ("knowledge_documents", "?canonical_key=eq.it-rules-2026"))

        # Now verify partial failure never marks document indexed
        patched_statuses: list[str] = []

        def failing_chunk_rest(method: str, url: str, key: str, payload: object, query: str = "") -> object:
            if url.endswith("/knowledge_documents") and method == "POST":
                return [{"id": "doc-uuid-2"}]
            if url.endswith("/legal_provisions") and method == "GET":
                return []
            if url.endswith("/legal_provisions") and method == "POST":
                return [{"id": f"prov-uuid-{i}"} for i, _ in enumerate(payload)]  # type: ignore[arg-type]
            if url.endswith("/knowledge_chunks") and method == "POST":
                raise RuntimeError("simulated chunk write failure")
            if url.endswith("/knowledge_documents") and method == "PATCH" and isinstance(payload, dict):
                patched_statuses.append(str(payload.get("ingestion_status")))
                return []
            return []

        with self.assertRaisesRegex(RuntimeError, "simulated chunk write failure"):
            ingest.index_document(
                spec,
                doc_row,
                chunks,
                "https://example.supabase.co",
                "service-key",
                cfg,
                provisions=provisions,
                rest_fn=failing_chunk_rest,
            )
        self.assertNotIn("indexed", patched_statuses)
        self.assertEqual(patched_statuses, ["failed"])

    def test_freshness_assessment(self) -> None:
        spec = ingest.SourceSpec.from_dict(_make_sample_catalog_item(document_type="faq"))
        fresh = ingest.assess_source_freshness(spec, "2026-12-01", as_of_date="2026-12-08")
        self.assertEqual(fresh["freshness_status"], "fresh")
        stale = ingest.assess_source_freshness(spec, "2026-09-01", as_of_date="2026-12-08")
        self.assertEqual(stale["freshness_status"], "stale")
        self.assertTrue(stale["warnings"])

    def test_load_existing_entries_blocks_manual_review_and_checksum_mismatch(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            cat_path = tmp_path / "catalog.json"
            ext_dir = tmp_path / "extracted"
            ext_dir.mkdir()
            manifest_path = tmp_path / "manifest.json"

            items = [
                _make_sample_catalog_item(key="ok-doc"),
                _make_sample_catalog_item(key="low-ocr-doc", source_url="https://www.meity.gov.in/low.pdf", canonical_url="https://www.meity.gov.in/low.pdf"),
                _make_sample_catalog_item(key="bad-hash-doc", source_url="https://www.meity.gov.in/hash.pdf", canonical_url="https://www.meity.gov.in/hash.pdf"),
            ]
            cat_path.write_text(json.dumps(items), encoding="utf-8")

            ok_pages = [{"page": 1, "text": "1. Short title.—This Act may be called the Sample Act."}]
            ok_spec = ingest.SourceSpec.from_dict(items[0])
            ok_provs = ingest.parse_legal_provisions(ok_spec, ok_pages)
            ok_chunks = ingest.build_chunks(ok_spec, ok_pages, "1" * 64, provisions=ok_provs)

            (ext_dir / "ok-doc.json").write_text(json.dumps({"file_checksum": "1" * 64, "pages": ok_pages, "ocr_meta": {"ocr_status": "native_complete", "needs_manual_review": False}}), encoding="utf-8")
            (ext_dir / "low-ocr-doc.json").write_text(json.dumps({"file_checksum": "2" * 64, "pages": ok_pages, "ocr_meta": {"ocr_status": "ocr_low_confidence", "needs_manual_review": True}}), encoding="utf-8")
            (ext_dir / "bad-hash-doc.json").write_text(json.dumps({"file_checksum": "3" * 64, "pages": ok_pages, "ocr_meta": {"ocr_status": "native_complete", "needs_manual_review": False}}), encoding="utf-8")

            manifest_path.write_text(json.dumps({
                "documents": [
                    {**items[0], "verification_status": "verified_official", "extraction_status": "native_text", "ocr_status": "native_complete", "needs_manual_review": False, "file_checksum": "1" * 64, "chunks": len(ok_chunks)},
                    {**items[1], "verification_status": "verified_official", "extraction_status": "ocr_low_confidence", "ocr_status": "ocr_low_confidence", "needs_manual_review": True, "file_checksum": "2" * 64, "chunks": 1},
                    {**items[2], "verification_status": "verified_official", "extraction_status": "native_text", "ocr_status": "native_complete", "needs_manual_review": False, "file_checksum": "9" * 64, "chunks": 1},
                ]
            }), encoding="utf-8")

            entries, loaded_manifest = ingest.load_existing_entries(
                catalog_path=cat_path,
                schema_path=ingest.CATALOG_SCHEMA_PATH,
                manifest_path=manifest_path,
                extracted_dir=ext_dir,
            )
            self.assertEqual([e["key"] for e in entries], ["ok-doc"])
            skipped_keys = {item["key"] for item in loaded_manifest.get("index_skipped", [])}
            self.assertEqual(skipped_keys, {"low-ocr-doc", "bad-hash-doc"})

    def test_ocr_failure_sets_ocr_failed_and_blocks_indexing(self) -> None:
        spec = ingest.SourceSpec.from_dict(_make_sample_catalog_item())
        with patch.object(ingest, "_extract_native_pages_pypdfium2", return_value=[{"page": 1, "text": ""}]):
            pages, _, warnings, _, ocr_meta = ingest.extract_pdf(
                spec,
                b"%PDF-1.4 empty",
                pdf_backend="pypdfium2",
                render_page_fn=lambda b, p: object(),
                ocr_fn=lambda img: (_ for _ in ()).throw(RuntimeError("tesseract crashed")),
            )
        self.assertEqual(ocr_meta["ocr_status"], "ocr_failed")
        self.assertTrue(ocr_meta["needs_manual_review"])
        self.assertTrue(pages[0]["needs_manual_review"])
        self.assertTrue(any("OCR failed" in w for w in warnings))

    def test_single_source_of_truth_has_no_hardcoded_catalog_entries(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing_catalog = Path(tmp) / "missing.json"
            with self.assertRaises(ingest.CatalogValidationError):
                ingest.source_specs(catalog_path=missing_catalog)

    def test_real_catalog_enforces_dpdp_phased_commencement_and_audience_boundaries(self) -> None:
        by_key = {spec.key: spec for spec in ingest.source_specs()}
        self.assertGreaterEqual(len(by_key), 35)

        dpdp = by_key["dpdp-act-2023"]
        self.assertEqual(dpdp.commencement_status, "partially_commenced")
        self.assertEqual(ingest.resolve_provision_commencement(dpdp, "section", "2")[:3], ("2025-11-13", None, "in_force"))
        self.assertEqual(ingest.resolve_provision_commencement(dpdp, "subsection", "6", "9")[:3], ("2026-11-13", None, "in_force"))
        self.assertEqual(ingest.resolve_provision_commencement(dpdp, "clause", "27", "1", "d")[:3], ("2026-11-13", None, "in_force"))
        self.assertEqual(ingest.resolve_provision_commencement(dpdp, "subsection", "44", "2")[:3], ("2027-05-13", None, "future_commencement"))
        self.assertEqual(ingest.resolve_provision_commencement(dpdp, "section", "11")[:3], ("2027-05-13", None, "future_commencement"))

        # Verify 3-level section -> subsection -> clause parsing on DPDP s.27
        sample_dpdp = [{"page": 1, "text": "27. Powers and functions of Board.—(1) The Board shall exercise:\n(a) inquiry powers;\n(d) register Consent Managers."}]
        provs = ingest.parse_legal_provisions(dpdp, sample_dpdp)
        pkey_map = {p.provision_key: p for p in provs}
        self.assertEqual(pkey_map["dpdp-act-2023:clause:27:1:d"].commencement_status, "in_force")
        self.assertEqual(pkey_map["dpdp-act-2023:clause:27:1:d"].effective_from, "2026-11-13")
        self.assertEqual(pkey_map["dpdp-act-2023:clause:27:1:d"].parent_provision_key, "dpdp-act-2023:subsection:27:1:")
        self.assertEqual(pkey_map["dpdp-act-2023:clause:27:1:a"].commencement_status, "partially_commenced")

        # Audience and jurisdiction boundaries
        self.assertEqual(by_key["certin-directions-2022"].audience_scope, "organizational_reporting")
        self.assertEqual(by_key["certin-citizen-portal"].audience_scope, "general_public")
        self.assertEqual(by_key["maharashtra-it-adjudicating-officer"].audience_scope, "civil_adjudication")
        self.assertEqual(by_key["maharashtra-cyber-portal"].audience_scope, "law_enforcement_and_legal_aid")
        self.assertEqual(by_key["maharashtra-slsa-legal-aid"].jurisdiction, "Maharashtra")
        self.assertEqual(by_key["it-act-2000-indiacode"].provision_overrides[1].commencement_status, "repealed")
        self.assertEqual(
            [(o.provision_number, o.commencement_status, o.effective_to) for o in by_key["it-act-2000-collection"].provision_overrides],
            [(o.provision_number, o.commencement_status, o.effective_to) for o in by_key["it-act-2000-indiacode"].provision_overrides],
        )
        fake_collection_html = (
            b'<html><body><a href="https://www.meity.gov.in/static/it_act_2000.pdf">Information Technology Act 2000 PDF</a></body></html>'
        )
        with patch.object(ingest, "request_bytes", return_value=(fake_collection_html, "text/html", by_key["it-act-2000-collection"].source_url, None)):
            children = ingest.resolve_collection_links(by_key["it-act-2000-collection"])
        self.assertEqual(len(children), 1)
        self.assertEqual(ingest.resolve_provision_commencement(children[0], "section", "66A")[:3], ("2009-10-27", "2015-03-24", "repealed"))
        self.assertEqual(ingest.resolve_provision_commencement(children[0], "section", "43A")[:3], ("2009-10-27", "2027-05-12", "in_force"))
        self.assertEqual(by_key["sc-shreya-singhal-2015"].audience_scope, "judicial_precedent")
        self.assertEqual(by_key["sc-puttaswamy-privacy-2017"].audience_scope, "judicial_precedent")
        self.assertEqual(by_key["sc-arjun-panditrao-khotkar-2020"].audience_scope, "judicial_precedent")

    def test_upsert_provisions_deduplicates_duplicate_identity_tuples_in_batch(self) -> None:
        spec = ingest.SourceSpec.from_dict(_make_sample_catalog_item(key="dup-act"))
        pages = [
            {
                "page": 1,
                "text": (
                    "66E. Privacy.—Whoever captures private images.\n"
                    "66E. Privacy.—Whoever captures private images."
                ),
            }
        ]
        provs = ingest.parse_legal_provisions(spec, pages)
        self.assertEqual([p.provision_key for p in provs], ["dup-act:section:66E::", "dup-act:section:66E::#dup2"])
        posted_batches: list[list[dict[str, object]]] = []

        def fake_rest(method: str, url: str, key: str, payload: object, query: str = "") -> object:
            if method == "GET":
                return []
            if method == "POST":
                assert isinstance(payload, list)
                posted_batches.append(payload)
                return [{"id": f"prov-{i}"} for i, _ in enumerate(payload)]
            return []

        key_to_id = ingest.upsert_provisions(provs, "doc-1", "https://example.supabase.co", "service-key", rest_fn=fake_rest)
        self.assertEqual(len(posted_batches), 1)
        self.assertEqual(len(posted_batches[0]), 1)
        self.assertEqual(key_to_id["dup-act:section:66E::"], "prov-0")
        self.assertEqual(key_to_id["dup-act:section:66E::#dup2"], "prov-0")


class RecoveryRegressionTests(unittest.TestCase):
    def test_pdf_mime_and_octet_stream_validation_and_html_rejection(self) -> None:
        pdf_bytes = b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF"
        offset_pdf = b"\x81\x02\x02\x00%PDF-1.4\n1 0 obj\n%%EOF"
        html_error = b"<!DOCTYPE html><html><title>404 Not Found</title><body>Page Not Found</body></html>"

        self.assertTrue(ingest.looks_like_pdf(pdf_bytes, "application/pdf"))
        self.assertTrue(ingest.looks_like_pdf(pdf_bytes, "application/octet-stream"))
        self.assertTrue(ingest.looks_like_pdf(offset_pdf, "application/octet-stream"))
        # HTML disguised with application/pdf MIME must still be rejected
        self.assertFalse(ingest.looks_like_pdf(html_error, "application/pdf"))

        spec = ingest.SourceSpec.from_dict(_make_sample_catalog_item(expected_terms=["SAMPLE ACT"]))
        with patch.object(ingest, "request_bytes", return_value=(html_error, "text/html", "https://www.meity.gov.in/404", None)):
            with tempfile.TemporaryDirectory() as tmp:
                with patch.object(ingest, "RAW_DIR", Path(tmp)):
                    result = ingest.process_source(spec)
        self.assertEqual(result["verification_status"], "blocked")
        self.assertEqual(result["review_status"], "verified")  # review_status stays independent
        self.assertEqual(result["extraction_status"], "failed_html_error_page")
        self.assertIn("HTML", result["error"])

    def test_redirect_and_corrupted_truncated_pdf_handling(self) -> None:
        class FakeResp:
            status = 200

            def __init__(self, payload: bytes, final_url: str, ctype: str):
                self._payload = payload
                self._url = final_url
                self.headers = type("H", (), {"get_content_type": lambda _self: ctype})()

            def read(self) -> bytes:
                return self._payload

            def geturl(self) -> str:
                return self._url

            def __enter__(self) -> "FakeResp":
                return self

            def __exit__(self, *args: object) -> None:
                return None

        valid_pdf = b"%PDF-1.6\n%fake\n%%EOF"
        with patch.object(
            ingest,
            "urlopen",
            return_value=FakeResp(valid_pdf, "https://www.meity.gov.in/redirected/final.pdf", "application/octet-stream"),
        ):
            body, ctype, eff, warn = ingest.request_bytes("https://www.meity.gov.in/original.pdf")
        self.assertEqual(body, valid_pdf)
        self.assertEqual(ctype, "application/octet-stream")
        self.assertEqual(eff, "https://www.meity.gov.in/redirected/final.pdf")
        self.assertIsNone(warn)

        spec = ingest.SourceSpec.from_dict(_make_sample_catalog_item())
        with self.assertRaisesRegex(RuntimeError, "Corrupted or truncated PDF"):
            ingest.extract_pdf(spec, b"%PDF-1.7\ngarbage-corrupt-body", pdf_backend="pypdfium2")

        with patch.object(ingest, "_extract_native_pages_pypdf", return_value=[{"page": 1, "text": "1. Title.—Text enough words to pass native check safely for test."}]), \
             patch.object(ingest, "is_unusable_page_text", return_value=(False, None)):
            _, _, warns, _, _ = ingest.extract_pdf(spec, b"%PDF-1.7\n1 0 obj\n" + (b"x" * 260) + b"\nno eof marker", pdf_backend="pypdf")
        self.assertTrue(any("%%EOF" in w for w in warns))

    def test_collection_multiple_links_and_deduplication_and_space_url(self) -> None:
        encoded = ingest.canonicalize_url("https://i4c.mha.gov.in/theme/resources/User manual 1930.pdf")
        self.assertEqual(encoded, "https://i4c.mha.gov.in/theme/resources/User%20manual%201930.pdf")

        html = (
            b"<html><body>"
            b'<a href="/static/rules-2025.pdf">DPDP Rules 2025</a>'
            b'<a href="/static/rules-2025.pdf?utm_source=nav">DPDP Rules 2025</a>'
            b'<a href="/static/corrigendum-2025.pdf">Corrigendum to DPDP Rules 2025</a>'
            b"</body></html>"
        )
        col_spec = ingest.SourceSpec.from_dict(
            _make_sample_catalog_item(
                key="dpdp-rules-2025-collection",
                source_url="https://www.meity.gov.in/documents/act-and-policies/dpdp",
                canonical_url="https://www.meity.gov.in/documents/act-and-policies/dpdp",
                document_type="rule",
                source_kind="collection",
                resolver="dpdp-rules",
                expected_terms=["DATA PROTECTION"],
            )
        )
        with patch.object(ingest, "request_bytes", return_value=(html, "text/html", col_spec.source_url, None)):
            children = ingest.resolve_collection_links(col_spec)
        self.assertEqual(len(children), 2)
        self.assertEqual([c.document_type for c in children], ["rule", "corrigendum"])

    def test_line_break_terms_unverified_rejection_and_relative_commencement(self) -> None:
        spec = ingest.SourceSpec.from_dict(
            _make_sample_catalog_item(
                key="dpdp-notif",
                expected_terms=["DIGITAL PERSONAL DATA PROTECTION"],
                review_status="pending_review",
            )
        )
        ver_status, rev_status, warns = ingest.verify_source(
            spec,
            b"%PDF-1.6\n%%EOF",
            "application/octet-stream",
            "of the Digital\nPersonal\u0002 Data   Protection Act, 2023",
        )
        self.assertEqual(ver_status, "verified_official")
        self.assertEqual(rev_status, "pending_review")
        self.assertEqual(warns, [])

        # Missing expected terms -> needs_review while preserving catalog review_status, and rejected from index
        bad_ver, bad_rev, bad_warns = ingest.verify_source(spec, b"%PDF-1.6\n%%EOF", "application/pdf", "unrelated tender document")
        self.assertEqual(bad_ver, "needs_review")
        self.assertEqual(bad_rev, "pending_review")
        self.assertTrue(bad_warns)
        self.assertFalse(ingest.is_indexable_entry({"verification_status": bad_ver, "review_status": bad_rev})[0])

        gsr_text = (
            "New Delhi, the 13th November, 2025\n"
            "G.S.R. 843(E).—Central Government hereby appoints—\n"
            "(a) the date of publication of this notification in the Official Gazette as the date on which "
            "the provisions of section 2 and sections 18 of the said Act shall come into force;\n"
            "(b) one year from the date of publication of this gazette on which the provisions of "
            "sub-section (9) of section 6 and clause (d) of sub-section (1) of section 27 of the said Act shall come into force.\n"
            "(c) eighteen months from the date of publication of this gazette, on which the provision of "
            "sections 3 and 11 of the said Act shall come into force."
        )
        sched = ingest.parse_commencement_schedule(gsr_text)
        by_num = {(item["provision_number"], item["effective_from"]) for item in sched}
        self.assertIn(("2", "2025-11-13"), by_num)
        self.assertIn(("6", "2026-11-13"), by_num)
        self.assertIn(("27", "2026-11-13"), by_num)
        self.assertIn(("3", "2027-05-13"), by_num)

    def test_idempotent_provision_rerun_does_not_reinsert_duplicates(self) -> None:
        spec = ingest.SourceSpec.from_dict(_make_sample_catalog_item(key="idem-act"))
        pages = [{"page": 1, "text": "66E. Privacy.—(1) Punishment for capturing private image."}]
        provs = ingest.parse_legal_provisions(spec, pages)
        existing_rows = [
            {
                "id": f"prov-{i}",
                "act_key": p.act_key,
                "provision_type": p.provision_type,
                "provision_number": p.provision_number,
                "subsection_number": p.subsection_number,
                "clause_number": p.clause_number,
                "content_hash": p.content_hash,
            }
            for i, p in enumerate(provs)
        ]
        methods_called: list[str] = []

        def fake_rest(method: str, url: str, key: str, payload: object, query: str = "") -> object:
            methods_called.append(method)
            if method == "GET":
                return existing_rows
            if method == "POST":
                raise AssertionError("No duplicate POST expected for already-present identical provisions")
            return []

        mapping = ingest.upsert_provisions(provs, "doc-1", "https://example.supabase.co", "service-key", rest_fn=fake_rest)
        self.assertEqual(mapping["idem-act:section:66E::"], "prov-0")
        self.assertNotIn("POST", methods_called)

    def test_whole_page_form_extraction_html_stub_guard_and_marginalia_parsing(self) -> None:
        # Whole-page JSP <form> wrapper (e.g. CERT-In) must not strip main portal content
        jsp_html = (
            b"<html><head><title>CERT-In Home</title></head><body><form name='homePage'>"
            b"<div><table><tr><td><h2>CERT-In Cyber Advisories</h2>"
            b"<p>Official advisories on cyber security incidents, vulnerabilities, and citizen reporting guidance in India.</p>"
            b"</td></tr></table></div></form></body></html>"
        )
        cert_spec = ingest.SourceSpec.from_dict(_make_sample_catalog_item(key="certin", source_kind="html", document_type="advisory", expected_terms=["CERT-In"]))
        _, cert_text, _, _, _ = ingest.extract_html(cert_spec, jsp_html)
        self.assertIn("CERT-In Cyber Advisories", cert_text)
        ver, _, _ = ingest.verify_source(cert_spec, jsp_html, "text/html", cert_text)
        self.assertEqual(ver, "verified_official")

        # Tiny stub HTML (like 112.gov.in 26-byte cookie stub) must be flagged needs_review even if title matches
        stub_spec = ingest.SourceSpec.from_dict(_make_sample_catalog_item(key="erss-112", source_kind="html", document_type="emergency_guidance", expected_terms=["112"]))
        stub_ver, _, stub_warns = ingest.verify_source(stub_spec, b"<html><title>112.gov.in</title></html>", "text/html", "## 112.gov.in\n112.gov.in")
        self.assertEqual(stub_ver, "needs_review")
        self.assertTrue(any("insufficient readable content" in w for w in stub_warns))

        # Gazette marginalia section format without em-dash (e.g. BNS s.77) must parse cleanly
        bns_spec = ingest.SourceSpec.from_dict(_make_sample_catalog_item(key="bns-gazette"))
        gaz_pages = [{"page": 1, "text": "CHAPTER V\nOF OFFENCES AGAINST WOMAN\n77. Whoever watches or captures the image of a woman engaging in a private act shall be punished."}]
        gaz_provs = ingest.parse_legal_provisions(bns_spec, gaz_pages)
        self.assertEqual([p.provision_number for p in gaz_provs], ["77"])


if __name__ == "__main__":
    unittest.main()
