# Database and Supabase

Supabase is the supported backend boundary:

- Auth provides the browser/mobile session.
- PostgreSQL stores cases, incidents, timeline events, evidence metadata,
  provider objects, security profiles, Trusted Circle links, notifications,
  shared legal knowledge documents/provisions/chunks, and ephemeral legal
  research telemetry.
- RLS policies scope ordinary table access to the authenticated owner or an
  accepted recipient where explicitly defined. Shared knowledge tables
  (`knowledge_documents`, `knowledge_chunks`, `legal_provisions`) and
  ephemeral research tables (`legal_research_runs`, `legal_research_sources`,
  `legal_research_chunks`) have RLS enabled with browser roles revoked; reads
  go through `security definer` RPCs and Edge Functions.
- Edge Functions enforce authentication, app-unlock state, ownership,
  administrator checks, storage policy, and provider operations.
- The `zenom-evidence` bucket is private; provider object metadata remains
  separate from canonical PostgreSQL records.

## Migration workflow

Migrations are ordered by filename under [`supabase/migrations/`](../../supabase/migrations/).
Use an authorized project and apply them in order:

```text
supabase link --project-ref YOUR_PROJECT_REF
supabase db push
```

Deploy only the functions required by the configured features:

```text
supabase functions deploy case-record
supabase functions deploy evidence
supabase functions deploy evidence-access
supabase functions deploy evidence-action
supabase functions deploy security
supabase functions deploy storage-status
supabase functions deploy legal-navigator
supabase functions deploy notifications
```

The repository does not establish the state of any live project. Verify the
target project before applying migrations or deploying functions, and do not
assume `knowledge_documents`, `legal_provisions`, or `knowledge_chunks` are
populated until ingestion has been run against that project.

## Important boundaries

- `202610110001_zenom_case_and_storage.sql` establishes canonical case/evidence
  records, storage objects, upload attempts, derived-artifact placeholders, and
  owner policies. Later migrations add Drive OAuth, Legal Navigator provenance,
  2048-dim NVIDIA Nemotron-3 vectors (`202610150007`), research run logging
  (`202610190009`), jurisdiction retrieval (`202610190010`), app lock, Trusted
  Circle, notification inboxes, recovery, and sliding unlock expiry
  (`202610270001`).
- `202610210012_notification_channels.sql` creates in-app notification rows and
  an `in_app` notification job model. It does not configure SMS, WhatsApp, push,
  or email emergency delivery.
- The one-time Google Drive administrator bootstrap is service-role-only. Never
  run it from the browser.

## SafePath Phase 1 + Phase 2 knowledge schema & RPCs

- **`202612080001_safepath_knowledge_metadata_and_provisions.sql`** (strictly additive; preserves `vector(2048)`, existing HNSW/GIN indexes, existing `legal_research_runs.query_kind` constraint, and never deletes superseded legal versions):
  - Extends `public.knowledge_documents` with `authority_name`, `source_tier`
    (`curated_official`, `live_official`, `secondary_context`,
    `internal_guidance`, backfilling existing `verified_internal` rows to
    `internal_guidance`), `act_number`, `notification_number`,
    `enactment_date`, `effective_from`, `effective_to`, `commencement_status`,
    `territorial_scope`, `language`, `last_verified_at`, `review_status`,
    `ocr_status`, `superseded_by_document_id`, `supersedes_document_key`,
    `related_document_keys`, `audience_scope`, `is_active`, and widens
    `document_type` check additively for `notification`,
    `commencement_notification`, `direction`, `advisory`, `judgment`,
    `legal_aid_guidance`, and `internal_guidance`.
  - Creates `public.legal_provisions` (RLS enabled; revoked from `public`,
    `anon`, `authenticated`; `select`, `insert`, `update` granted only to
    `service_role`; `updated_at` and deterministic SHA-256 `provision_key`
    triggers; `'simple'` weighted generated `search_vector`; unique version
    index `legal_provisions_version_uidx` plus `legal_provisions_provision_key_uidx`
    for PostgREST `?on_conflict=provision_key` upserts; indexes on
    `(act_key, provision_number)`, `(parent_provision_id)`,
    `(effective_from, effective_to, commencement_status)`, `gin(search_vector)`,
    `(jurisdiction)`, and `(document_id, provision_number)`).
  - Extends `public.knowledge_chunks` with `provision_id` (FK to
    `public.legal_provisions(id)`), `subsection_ref`, `clause_ref`,
    `has_proviso`, `has_explanation`, `ocr_confidence`, and
    `needs_manual_review`.
  - Extends `public.legal_research_runs` (`primary_category`,
    `secondary_intents`, `answer_type`, `evidence_sufficiency`, `sub_queries`;
    widens `status` additively to permit `skipped_sufficient_corpus`) and
    `public.legal_research_sources` (`source_tier`, `source_quality`).
- **`202612080002_safepath_retrieval_rpcs.sql`** (keeps `search_knowledge_chunks` and `search_knowledge_chunks_v2` untouched; all new RPCs are `security definer set search_path = public`, revoked from `public, anon`, granted to `authenticated, service_role`):
  - `public.search_knowledge_chunks_v3(p_query, p_query_embedding vector(2048), p_match_count default 36, p_jurisdiction, p_as_of_date, p_include_internal default true)`:
    returns up to 50 candidates, filters `is_active = true`,
    `needs_manual_review = false`, `review_status`, and `ocr_status`, supports
    `'Maharashtra'` / `'Maharashtra (India)'` matching both `'Maharashtra'` and
    `'India'`, and surfaces provision-level commencement/validity metadata.
  - `public.search_legal_provisions(p_query, p_act_key, p_provision_number, p_jurisdiction, p_as_of_date, p_match_count default 12)`:
    combines exact act/provision lookup, `'simple'` FTS, and computed
    date-aware `validity_status` (`in_force`, `not_yet_commenced`,
    `partially_commenced`, `superseded`, `repealed`, `superseded_or_expired`,
    `guidance_active`, `unknown`).
  - `public.expand_knowledge_chunk_context(p_chunk_ids text[], p_window default 1)`:
    returns deduplicated sibling chunks in `(document_id, section_ref)` or the
    `chunk_index` window alongside linked `legal_provisions` and
    `parent_provision_id` proviso/explanation context.

## Local catalog validation, extraction, and indexing

```text
python scripts/ingest_knowledge.py --validate-catalog
python scripts/ingest_knowledge.py --extract
python scripts/ingest_knowledge.py --index-existing --dry-run
python scripts/ingest_knowledge.py --index-existing
```

- `data/legal_sources.json` is validated against `data/legal_sources.schema.json`.
- `--extract` writes local artifacts only into gitignored `knowledge/raw/`,
  `knowledge/extracted/`, and `knowledge/manifest.json`.
- `--index-existing` requires `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and
  the configured `2048`-dimensional embedding provider (`NVIDIA_API_KEY` by
  default, or explicit `ZENOM_EMBEDDING_PROVIDER=gemini` with `GEMINI_API_KEY`).
  Low-confidence/failed OCR (`needs_manual_review = true`) is never
  automatically indexed as verified statutory text.
