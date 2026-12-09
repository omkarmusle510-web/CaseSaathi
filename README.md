# CaseSaathi

> When harassment becomes a pattern, Zenom turns the fragments into a record.

Zenom is an evidence-first incident documentation and case intelligence
application. A user creates a case, records incidents and timeline entries,
preserves original evidence, and reviews the record. Zenom assists; the user
decides. It does not determine guilt, submit complaints, silently share
evidence, or provide legal advice.

## Status and limitations

The supported application is the React/Vite web client with Supabase Auth,
PostgreSQL, private Storage, Row Level Security, and Supabase Edge Functions.
A Flutter client is maintained in [`mobile/`](./mobile/).

The repository is a development workspace, not a claim of a live production
deployment. The current checkout does not contain a verified public APK release
asset, CI workflow, or production Supabase configuration. Case operations remain
disabled until a Supabase project, migrations, functions, and public client
configuration are supplied.

- Website: <https://zenom.vercel.app/>
- Android download: not published in the repository; do not treat a debug APK
  or an unverified URL as a release download.
- Live Google Drive uploads, live production SafePath answer/embedding
  availability without configured server credentials and indexed database
  state, OCR/transcription on user-uploaded private evidence, continuous
  location tracking, and external emergency messaging are not claimed here.

See [features and limitations](./docs/product/features-and-limitations.md) for
the verified capability matrix.

## Problem and intended users

Zenom is intended for people who need a private, user-controlled record of
incidents, evidence, uncertainty, and supporting context. It is designed to
preserve original uploads and provenance while keeping sharing explicit. It is
not an emergency-response service, a law-enforcement system, or a substitute
for qualified legal or safety advice.

## Capabilities

### Implemented in the supported stack

- Authenticated React case workspace with Dashboard, Evidence Vault, Incident
  Timeline, SafePath, Complaint Builder, Trusted Circle, and account settings.
- Case, incident, timeline, uncertainty, and provenance records.
- Protected original-evidence upload, SHA-256 hashing, stable evidence IDs,
  MIME/size metadata, duplicate detection, verification, retry, reconciliation,
  retrieval, and deletion states.
- Private Supabase Storage as the default evidence destination.
- Optional Google Drive provider adapters behind server policy, authorization,
  administrator controls, and explicit per-upload consent.
- SafePath / Legal Navigator: question-first 19-intent classification (with
  optional `Auto-detect` topic hint and PII redaction), 7-stage hybrid RRF +
  statutory provision + sibling/parent context retrieval (`2048`-dimensional
  NVIDIA Nemotron-3 default embeddings), adaptive structured responses,
  conditional Tavily web research constrained by an explicit official-source
  host allowlist across 4 trust levels (`curated_official`, `live_official`,
  `secondary_context`, `internal_guidance`), strengthened citation/provision
  auditing, and a Flutter `"External sources consulted"` UI.
- Trusted Circle linking, app PIN/unlock state, emergency event creation, and
  authenticated in-app notification rows.
- One-shot recent location snapshots after permission and consent; no live
  tracking.

### Planned, optional, or unverified

- OCR, transcription, vision, multimodal extraction, and derived artifacts for
  user-uploaded private case evidence remain bounded later phases (only
  legal-corpus PDF ingestion in `scripts/ingest_knowledge.py` performs
  page-level `pypdfium2` + `pytesseract` OCR fallback, gated behind manual
  review when confidence is below threshold).
- A public Android release is not verified.
- No external SMS, WhatsApp, push, or guaranteed emergency-service delivery is
  configured.
- The legacy Python foundation is preserved for historical/testing purposes and
  is not the supported product backend.

## Architecture

The verified architecture is documented in [docs/architecture/](./docs/architecture/)
and summarized below:

```mermaid
flowchart LR
  User[Zenom user] --> Web[React/Vite web client]
  Mobile[Flutter mobile client] --> Auth[Supabase Auth]
  Web --> Auth
  Web --> Edge[Supabase Edge Functions]
  Mobile --> Edge
  Auth --> Edge
  Edge --> DB[(PostgreSQL + RLS)]
  Edge --> Bucket[(Private zenom-evidence bucket)]
  Edge -. optional, consented .-> Drive[Google Drive adapter]
  Edge -. bounded, redacted .-> Research[Tavily / embedding / answer providers]
  Device[Permissioned one-shot location] --> Web
  Edge --> Inbox[(Trusted Circle in-app inbox)]
  Inbox --> Recipient[Linked recipient account]
```

Read the [system context](./docs/architecture/system-context.mmd) and
[application architecture](./docs/architecture/application-architecture.mmd)
for editable diagrams.

## Evidence and emergency data lifecycle

Evidence is selected by the user, submitted with an authenticated request, size
and type checked, hashed, recorded in PostgreSQL, and uploaded through the
server-controlled storage router. The operation is reported as complete only
after provider verification. Original evidence and future derived artifacts are
separate concepts.

An emergency event is recorded after an app-lock failure or manual trigger.
Location capture is a permissioned one-shot lookup. Coordinates are attached
only when the server confirms the update. Linked Trusted Circle accounts see
durable in-app inbox rows; the implementation does not claim that a recipient
has read them.

See the [evidence lifecycle](./docs/architecture/evidence-lifecycle.mmd) and
[emergency location flow](./docs/architecture/emergency-location-flow.mmd).

## Technology stack

- Web: React 19, Vite 7, JSX, `@supabase/supabase-js`
- Mobile: Flutter/Dart, `supabase_flutter`, `file_picker`, `geolocator`,
  `url_launcher`
- Backend: Supabase Auth, PostgreSQL, Storage, RLS, TypeScript/Deno Edge
  Functions
- SafePath corpus & research: externalized legal catalog
  ([`data/legal_sources.json`](./data/legal_sources.json) validated against
  [`data/legal_sources.schema.json`](./data/legal_sources.schema.json), 37
  entries), legal-aware provision parsing and chunking
  (`scripts/ingest_knowledge.py` with `pypdf`/`pypdfium2` + `pytesseract` PDF
  OCR fallback), PostgreSQL hybrid RRF and `legal_provisions` RPCs
  (`2048`-dimensional NVIDIA Nemotron-3 embeddings by default, explicit Gemini
  `2048`-dim adapter), conditional Tavily live-official web verification, and
  Groq/NVIDIA structured answer generation with claim/provision auditing
- Tests: Node test runner through `tsx` (`npm test`), Python `unittest` suites
  for catalog/ingestion (`tests/test_ingest_embeddings.py`,
  `tests/test_catalog_and_ingestion.py`) and the preserved foundation, and
  Flutter tests under `mobile/test/`

## Repository structure

| Path | Purpose |
| --- | --- |
| [`src/`](./src/) | Supported React/Vite client and browser API adapters |
| [`mobile/`](./mobile/) | Flutter client, native configuration, and mobile tests |
| [`data/`](./data/) | Curated SafePath legal source catalog (`legal_sources.json`), JSON Schema (`legal_sources.schema.json`), and reference JSON files |
| [`supabase/functions/`](./supabase/functions/) | Authenticated Edge Functions and shared server modules |
| [`supabase/migrations/`](./supabase/migrations/) | Ordered database, RLS, storage, security, knowledge/provision, and notification migrations |
| [`tests/`](./tests/) | Supported TypeScript tests (`npm test`), Python catalog/ingestion tests, and preserved Python foundation tests |
| [`scripts/`](./scripts/) | Knowledge catalog validation, PDF/HTML extraction, OCR fallback, provision parsing, and embedding indexing (`ingest_knowledge.py`) |
| [`knowledge/`](./knowledge/) | SafePath internal guidance Markdown (`guidance/`), ingestion docs (`README.md`), and local gitignored extraction/manifest artifacts |
| [`server/`](./server/) and [`zenom/`](./zenom/) | Earlier Python foundation; not the supported product backend |
| [`docs/`](./docs/) | Maintainer and contributor documentation |

## Development

Requirements:

- Node.js 20 or newer
- A configured Supabase project for live case operations
- Flutter/Dart only when working on the mobile client
- Supabase CLI for applying migrations and deploying functions

```text
npm install
npm run dev
npm run build
npm test
```

The Vite server uses `127.0.0.1:5173` by default. For mobile commands and
redirect configuration, see [mobile/README.md](./mobile/README.md).

Environment variables are documented in
[docs/development/environment-variables.md](./docs/development/environment-variables.md).
Only `VITE_*` values and mobile `--dart-define` values belong in client
configuration; service-role, OAuth, email, research, and model credentials stay
server-side.

## Supabase setup and release notes

Apply migrations in filename order with an authorized Supabase session, then
deploy the functions required by the configured features. The database and
function workflow is documented in
[docs/development/database-and-supabase.md](./docs/development/database-and-supabase.md).

Web deployment guidance is in
[docs/deployment/web-deployment.md](./docs/deployment/web-deployment.md).
Flutter release guidance is in
[docs/deployment/android-release.md](./docs/deployment/android-release.md).
Those documents distinguish repository-supported steps from actions that still
require an operator, provider account, signing key, or live environment.

## Privacy and security

- Never commit `.env`, provider credentials, access tokens, refresh tokens,
  private keys, service-role keys, or private incident data.
- Browser-visible Supabase values are public project URL and anon/publishable
  key only.
- Ownership, app-unlock, administrator, storage-routing, and notification
  authorization checks are server-side responsibilities.
- External evidence routing requires explicit consent and does not silently
  merge provider quotas or fail over between accounts.
- Location is a recent snapshot, not continuous tracking.

See [`SECURITY.md`](./SECURITY.md) and
[features and limitations](./docs/product/features-and-limitations.md).

## Contributing and license

Read [`CONTRIBUTING.md`](./CONTRIBUTING.md) before changing code or
documentation. No repository license file was verified in this checkout, so no
license is asserted here.
