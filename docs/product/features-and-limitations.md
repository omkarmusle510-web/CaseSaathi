# Features and limitations

| Area | Status | Notes |
| --- | --- | --- |
| Case workspace | Implemented | Protected case, incident, timeline, and evidence views |
| Original evidence | Implemented | Hashing, metadata, private storage, verification, retry, reconciliation |
| Google Drive | Optional/incomplete | Adapters and OAuth paths exist; live authorization/upload is not verified |
| SafePath / Legal Navigator | Implemented in repository (configuration and deployment required) | Question-first 19-intent classification (`Auto-detect` topic default), 7-stage retrieval (`search_knowledge_chunks_v3`, `search_legal_provisions`, `expand_knowledge_chunk_context`, 2048-dim NVIDIA Nemotron-3 default), adaptive structured answers, conditional Tavily verification via explicit official-host allowlist across 4 trust tiers (`curated_official`, `live_official`, `secondary_context`, `internal_guidance`), strengthened `auditGeneratedClaims()`, and Flutter `"External sources consulted"` UI |
| Legal-corpus PDF ingestion OCR fallback | Implemented in ingestion tooling | `scripts/ingest_knowledge.py` runs page-level `pypdfium2` + `pytesseract` OCR only on sparse (`< 40` word chars) or garbled PDF pages; low-confidence (`< 0.70`) or failed OCR flags `needs_manual_review = true` and is never auto-indexed as verified law |
| User-evidence OCR/transcription/vision | Planned (not implemented) | Derived-artifact schema exists for user-uploaded private case evidence, but OCR, transcription, vision, and multimodal processors are not active on user evidence |
| Trusted Circle | Implemented | Account linking and recipient-scoped authenticated inbox |
| Emergency location | Implemented as snapshot | One-shot recent location only; permission and server confirmation are required |
| Live tracking | Not supported | No continuous location stream is claimed |
| Emergency delivery | Not supported | No SMS, WhatsApp, push, or guaranteed emergency-service contact |
| Android public release | Unverified | No release asset was verified in this checkout |
| Python backend | Preserved legacy foundation | Not the supported product entry point |

## SafePath scope, trust hierarchy, and deployment boundaries

- **Single source of truth catalog**: `data/legal_sources.json` (validated against `data/legal_sources.schema.json`) holds 37 curated entries (`32` `curated_official` and `5` `internal_guidance`, covering `32` `India` and `5` `Maharashtra` sources). It records phased commencement dates explicitly (for example, DPDP Act, 2023 / DPDP Rules, 2025 phases effective `2025-11-13`, `2026-11-13`, and `2027-05-13` `future_commencement`), separates organizational directions (CERT-In `organizational_reporting`) and civil adjudication (Maharashtra IT Adjudicating Officer `civil_adjudication`) from citizen criminal reporting (112 / NCRP / 1930 / MahaCyber), and never treats draft Bills as enacted law.
- **Trust tiers**: `curated_official` (Level 1) and `live_official` (Level 2 — provisional, pending human legal review) may support grounded legal claims; `secondary_context` (Level 3 — contextual only) cannot independently support legal claims; `internal_guidance` (Level 4) covers platform safety/workflow guidance only and is never presented as government legislation.
- **No live deployment claim**: Repository code and migrations do not mean a live Supabase project is already migrated, seeded, or backed by live embedding/LLM/Tavily keys. Migrations `202612080001` and `202612080002`, edge function deployment, `scripts/ingest_knowledge.py --index-existing`, and server-side secrets must all be applied against an authorized project before live use.

CaseSaathi / Zenom is not legal advice, does not determine guilt, does not
guarantee evidence admissibility, and does not guarantee recipient or
emergency-service response.
