# CaseSaathi SafePath Trusted Knowledge

This directory is the local working area for the shared CaseSaathi SafePath
Legal Navigator knowledge base.

## Directory & Catalog Layout

- `../data/legal_sources.json` is the **single source of truth** for all curated
  official Indian legal sources, notifications, judicial precedents, and
  internal platform guidance.
- `../data/legal_sources.schema.json` defines the JSON Schema (Draft 2020-12)
  enforced by `scripts/ingest_knowledge.py` via `jsonschema`, including
  `source_tier`, `audience_scope`, `commencement_status`, `review_status`,
  `supersedes`, `related_documents`, and per-section `provision_overrides` for
  phased commencement (such as the DPDP Act, 2023 and DPDP Rules, 2025).
- `raw/` contains downloaded source files and is ignored by Git.
- `extracted/` contains normalized extraction reports (page text, OCR metadata,
  parsed `legal_provisions`, and commencement schedules) and is ignored by Git.
- `guidance/` contains CaseSaathi/Zenom internal guidance Markdown files. These
  documents carry `source_tier: "internal_guidance"` and `commencement_status:
  "guidance_active"`, and are never presented as government legislation.
- `manifest.json` is written by `scripts/ingest_knowledge.py` and records the
  source URL, checksums, extraction/OCR status, freshness check, provision and
  chunk counts, and indexing result. It is ignored by Git.

## Extraction, OCR Fallback & Legal-Aware Chunking

1. **PDF & HTML Extraction**: Native PDF text extraction supports both `pypdf`
   and `pypdfium2` while preserving 1-based page numbers. HTML sources are parsed
   with BeautifulSoup (`h1`-`h4` headings preserved), and `workspace://` Markdown
   guidance is read directly from `knowledge/guidance/`.
2. **Page-Level OCR Fallback**: Any PDF page with missing/sparse text
   (`< 40` word characters) or garbled glyphs (`\ufffd`, `(cid:...)`, or
   corrupted character distribution) is rendered to an image via `pypdfium2`
   (or `pdf2image` if available) and processed with `pytesseract` (`tesseract`).
   - Document `ocr_status` is recorded as `not_required`, `native_complete`,
     `ocr_applied`, `ocr_low_confidence`, or `ocr_failed`.
   - OCR confidence is normalized to `0.0..1.0` (`OCR_MIN_CONFIDENCE = 0.70`).
   - Any document or chunk with `ocr_low_confidence`, `ocr_failed`, or
     `review_status = "needs_manual_review"` is flagged with
     `needs_manual_review = true` and is **never** indexed automatically as
     verified statutory text.
3. **Provision Parsing & Phased Commencement**: Statutory documents parse
   chapters, sections, rules, subsections, clauses, provisos, explanations,
   illustrations, and amendment notes into `legal_provisions` records with
   parent-child links (`parent_provision_id`). Per-section `effective_from` and
   `commencement_status` are resolved strictly from `provision_overrides` or
   document commencement metadata—never inferred from `publication_date`.
4. **Legal-Aware Chunking (`legal-aware-provisions-v2`)**: Complete sections,
   subsections, provisos, and explanations are kept together whenever within
   `MAX_CHUNK_TOKENS` (`550`), splitting oversized sections only at clean
   subsection/unit boundaries with deterministic `zk_` chunk IDs and SHA-256
   `content_hash` digests.

## Reproducible Pipeline Commands

Run commands from the repository root:

```text
python scripts/ingest_knowledge.py --validate-catalog
python scripts/ingest_knowledge.py --extract
python scripts/ingest_knowledge.py --manifest-only
python scripts/ingest_knowledge.py --index-existing --dry-run
python scripts/ingest_knowledge.py --index-existing
```

Useful optional flags:
- `--source-key <key>` (repeatable or comma-separated) to target specific catalog entries.
- `--no-download` to re-extract from cached `knowledge/raw/` files.
- `--dry-run` to validate, parse, and report planned indexing without calling
  embedding APIs or writing to Supabase.

## Embeddings, Idempotency & Privacy

- `--index-existing` requires `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`
  and uses the explicit embedding configuration in `.env`.
- The default embedding contract is **NVIDIA NIM** `nvidia/nemotron-3-embed-1b`
  with `vector(2048)` dimensions (`EMBEDDING_DIMENSIONS = 2048`). An explicit
  Gemini adapter is available only when `ZENOM_EMBEDDING_PROVIDER=gemini` is
  configured and passes the same 2048-dimensional finite-value check. There is
  no silent fallback between providers.
- Unchanged verified chunks already stored with the active embedding model and
  2048-dim vector are reused idempotently.
- Superseded legal versions are marked inactive (`is_active = false`,
  `commencement_status = "superseded"`, `superseded_by_document_id`) and are
  **never deleted**.
- Documents are never marked `ingestion_status = "indexed"` until all
  `legal_provisions` and `knowledge_chunks` upserts complete and verify.
- The shared index **never** receives user screenshots, private messages,
  incident narratives, or case evidence bytes.
