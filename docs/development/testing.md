# Testing

## Web and server modules

The supported TypeScript command is defined in `package.json`:

```text
npm test
```

It runs deterministic `tsx --test` suites covering storage routing, Google
Drive OAuth, Legal Navigator classification, 7-stage retrieval, official-source
verification, and claim/provision auditing (`tests/legal_research.test.ts` and
`tests/legal_navigator_pipeline.test.ts`), app lock, LLM configuration,
notification jobs/UI, emergency recovery, and emergency location behavior.

If running the SafePath pipeline suite standalone:

```text
npx tsx --test tests/legal_navigator_pipeline.test.ts
```

Build the web client with:

```text
npm run build
```

## SafePath legal catalog & ingestion (Python)

Validate the curated source catalog and run offline unit tests for PDF/HTML
extraction, `pypdfium2` + `pytesseract` OCR fallback and low-confidence review
gating, statutory provision parsing, DPDP phased commencement mapping,
legal-aware chunking (`legal-aware-provisions-v2`), SHA-256 checksums,
idempotent upserts, supersession without deletion, and `2048`-dim embedding
validation:

```text
python scripts/ingest_knowledge.py --validate-catalog
python -m unittest tests/test_ingest_embeddings.py tests/test_catalog_and_ingestion.py -v
```

To inspect local extraction on an offline Markdown guidance source (writes only
to gitignored `knowledge/extracted/` and `knowledge/manifest.json`):

```text
python scripts/ingest_knowledge.py --extract --source-key evidence-preservation --no-download
```

## Preserved Python foundation tests

`tests/test_foundation.py` and `tests/test_http.py` cover the earlier preserved
Python foundation rather than the supported React/Flutter/Supabase product stack
(`tests/test_http.py` carries a pre-existing branding check expecting `Zenom`
in static HTML now branded `CaseSaathi`).

## Flutter

From `mobile/`:

```text
flutter pub get
dart format lib
flutter analyze
flutter test --no-pub
```

Mobile tests cover models, widgets, authentication/app-lock contracts,
evidence upload, emergency flow/location permissions, notifications, and SafePath
Phase 1/2 structured responses, `"External sources consulted"` trust-tier UI,
and `Auto-detect` topic behavior (`mobile/test/safepath_test.dart`). (Use
`flutter test` if `.dart_tool/package_config.json` has not been generated yet via
`flutter pub get`.)

No coverage percentage or live-provider integration result is claimed here.
Tests using provider adapters use synthetic fixtures/mocks; live Supabase,
Drive, email, model, and research credentials are not required by the
deterministic test commands.
