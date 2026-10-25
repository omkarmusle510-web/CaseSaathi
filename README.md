# Zenom

> When harassment becomes a pattern, Zenom turns the fragments into a record.

Zenom is an evidence-first incident documentation and case intelligence
application. The case record is the product: the user creates a case, records
incidents and timeline entries, preserves original evidence, and reviews the
record. Zenom assists; the user decides. It does not determine guilt, submit
complaints, or silently share evidence.

## Current implementation

The supported application stack is the corrected SafeHer-compatible direction:

- React 19 + Vite + JSX frontend (`src/`)
- Supabase Auth, PostgreSQL, private Storage, and Row Level Security
- Supabase Edge Functions in TypeScript/Deno (`supabase/functions/`)
- Modular storage providers for private Supabase Storage and two separate
  Google Drive accounts
- Node's built-in test runner through `tsx` for deterministic provider tests

The repository also contains the earlier standard-library Python foundation in
`server/`, `zenom/`, `run.py`, and the original Python tests. It is preserved
because it was created before the stack correction, but it is not the supported
application entry point. Use the React/Vite and Supabase paths below; do not
start the legacy Python server as the product backend.

## What is implemented now

- Auth-aware React case workspace with five functional primary pages: Dashboard,
  Evidence Vault, 02 — Incident Timeline, Zenom SafePath, and Complaint Builder.
- Case creation through a protected Edge Function.
- User-created incident and timeline records with uncertainty/certainty fields.
- Original evidence upload through a protected Edge Function.
- SHA-256 hashing before provider upload, stable Zenom evidence IDs, MIME/size
  metadata, and separate original/derived-artifact boundaries.
- Supabase PostgreSQL as canonical metadata source of truth.
- Private `zenom-evidence` bucket policy scoped to the authenticated user's
  first path segment.
- Private Zenom Storage as the backend-controlled default destination. External
  Drive routing is unavailable unless an explicit server policy enables one
  approved account and the user consents for that upload.
- Independent account identifiers and quota models; no quota merging or silent
  failover.
- Google Drive API adapter using server-side bearer authorization only.
- Explicit external-processing consent required for either Drive destination.
- Idempotent object paths, duplicate detection, provider verification after
  upload, retry states, deletion verification, and reconciliation states.
- Visible case-wide storage status, retrieval/delete/reconciliation actions, and
  administrator-only central provider controls.
- Bounded Legal Navigator path with approved-corpus retrieval plus optional
  question-specific Tavily web research. Search queries are identifier-redacted,
  candidate pages are fetched and inspected server-side, question-specific
  sources remain separate from the trusted corpus, and generated claims must
  pass an exact-source citation audit. Its active embedding contract is NVIDIA
  NIM `nvidia/nemotron-3-embed-1b` with `vector(2048)`; it does not ingest user
  evidence.
- Deterministic mock tests for routing, authorization, upload verification,
  duplicate handling, metadata failures, deletion, and private object paths.

## Honest capability status

The current workspace has no Supabase project URL, Auth users, database, or
Google OAuth authorization configured. Therefore:

- The frontend builds and runs, but case operations remain disabled until
  Supabase is configured and a user signs in.
- The Drive adapters are implemented and tested with mocks, but no live Drive
  upload is claimed.
- A Google AI Pro or AI Plus subscription is not treated as an API credential.
  Each account requires separate supported Google Drive API authorization,
  account identifier, folder policy, and server-side token handling.
- No service-role key, refresh token, access token, client secret, or other
  credential belongs in frontend code, database rows, logs, or this repository.
- OCR, transcription, vision, and multimodal extraction remain later bounded
  phases. The Legal Navigator ingestion and retrieval path is implemented, but
  the linked project has only been verified through the NVIDIA embedding and
  Supabase retrieval path. The configured DeepSeek V4 Flash endpoint returned
  HTTP 410 during answer-generation smoke testing, so no generated legal
  answer or deployed Edge Function path is claimed.

## Setup

Requirements:

- Node.js 20+ (Node 24 was used for the local checks)
- A Supabase project for live case/evidence operations
- Supabase CLI for applying migrations and deploying functions (not installed
  in the current environment)

Install frontend dependencies:

```text
npm install
```

Create `.env.local` for Vite using the public project values only:

```text
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-public-anon-key
```

The anon key is expected in the browser. Never put a Supabase service-role key
or provider credential in `VITE_*` variables.

Apply the migration with an authorized Supabase CLI/session:

```text
supabase link --project-ref YOUR_PROJECT_REF
supabase db push
```

The Trusted Circle in-app notification migration is
`202610210012_notification_channels.sql`. It adds authenticated recipient
linking, recipient-scoped inbox rows, idempotent manual emergency events, and
the event-triggered location snapshot fields. No external messaging provider
or notification worker is required.

The emergency recovery migration is
`202610250015_emergency_recovery.sql`. It adds the optional registration-profile
phone fields and a server-only, short-lived, single-use recovery-code store. The
recovery path currently uses the configured server email provider only; phone
numbers are not treated as an SMS delivery mechanism, and no code is reported
as provider-accepted unless the provider returns a delivery identifier. A
provider-accepted email is not the same as confirmed mailbox delivery; the
locked user can enter the code only if the contact actually receives it.

The forward workflow hardening migration is `202610130004_case_workflow_hardening.sql`.
It strengthens case/incident/evidence ownership checks, preserves evidence IDs
across matching retries, and adds administrator-only Drive disconnect handling.

The Legal Navigator research migration is
`202610190009_legal_research_runs.sql`. It stores redacted, question-specific
research provenance separately from the approved `knowledge_documents` corpus;
Tavily results begin as pending and cannot be approved by a browser client.

Apply `202610190010_legal_knowledge_jurisdiction.sql` with it to enable strict
jurisdiction-scoped approved-corpus retrieval. The Edge Function retains a
temporary compatibility fallback with an explicit warning while that migration
is being rolled out.

The migration creates the canonical case, incident, timeline, storage-account,
evidence, storage-object, upload-attempt, and private-bucket policy records.
It also creates transactional RPCs for upload, failure, reconciliation, and
deletion state transitions.

Run the frontend locally:

```text
npm run dev
```

Open the printed localhost URL. The Vite dev server is configured for
`127.0.0.1` by default.

## Server-side provider configuration

Set these as Supabase Edge Function secrets, not frontend environment values:

```text
SUPABASE_PROJECT_REF=your-project-ref
SUPABASE_SERVICE_ROLE_KEY=server-side-service-role-key
ZENOM_WEB_ORIGIN=http://127.0.0.1:5173
ZENOM_ENABLE_EXTERNAL_STORAGE=false
ZENOM_EXTERNAL_STORAGE_PROVIDER=google_drive_pro

# Optional because this is the registered product URI used by default. If set,
# it must be exactly this value and must match SUPABASE_URL's project origin.
GOOGLE_DRIVE_OAUTH_CALLBACK_URL=https://ekyqwuhszpcaqesfsqzn.supabase.co/functions/v1/google-drive-oauth-callback
ZENOM_OAUTH_ENCRYPTION_KEY=base64url-encoded-32-byte-server-key

GOOGLE_DRIVE_PRO_CLIENT_ID=server-side-google-oauth-client-id
GOOGLE_DRIVE_PRO_CLIENT_SECRET=server-side-google-oauth-client-secret
GOOGLE_DRIVE_PRO_FOLDER_ID=authorized-folder-id

GOOGLE_DRIVE_PLUS_CLIENT_ID=server-side-google-oauth-client-id
GOOGLE_DRIVE_PLUS_CLIENT_SECRET=server-side-google-oauth-client-secret
GOOGLE_DRIVE_PLUS_FOLDER_ID=authorized-folder-id

# Legal Navigator: independent embedding, research, and answer-generation services.
ZENOM_EMBEDDING_PROVIDER=nvidia
ZENOM_EMBEDDING_MODEL=nvidia/nemotron-3-embed-1b
ZENOM_EMBEDDING_DIMENSIONS=2048
ZENOM_EMBEDDING_BATCH_SIZE=32
NVIDIA_API_KEY=server-side-nvidia-api-key
ZENOM_LLM_PROVIDER=groq
ZENOM_NVIDIA_CHAT_MODEL=deepseek-ai/deepseek-v4-flash
ZENOM_GROQ_CHAT_MODEL=openai/gpt-oss-120b
ZENOM_GROQ_BASE_URL=https://api.groq.com/openai/v1
ZENOM_GROQ_REASONING_EFFORT=medium
GROQ_API_KEY=server-side-groq-api-key
# GEMINI_API_KEY is used only when Gemini is explicitly selected for embeddings.
GEMINI_API_KEY=server-side-gemini-api-key

# Optional Tavily question-specific web research. This is server-side only;
# results stay pending/unapproved and never enter knowledge_documents automatically.
TAVILY_API_KEY=server-side-tavily-api-key
ZENOM_ENABLE_WEB_RESEARCH=true
ZENOM_RESEARCH_SEARCH_URL=https://api.tavily.com/search

# Trusted Circle invitation link base (server-side, optional)
ZENOM_TRUSTED_CIRCLE_INVITE_URL=https://your-web-origin.example/trusted-circle/accept
```

The embedding provider is never inferred from whichever key happens to exist.
NVIDIA remains the default for the 2048-dimensional retrieval embeddings, while
Groq is the default for answer generation. Set `ZENOM_LLM_PROVIDER=nvidia` to
select NVIDIA answer generation explicitly; changing the answer provider does
not change stored vectors or retrieval. Configure these values with
`supabase secrets set` for deployed Edge Functions and in the ignored local
`.env` for server-side ingestion.

### Trusted Circle and app lock

After passwordless email authentication, Zenom requires the owner's six-digit
server-verified app PIN before loading private workspace records. Trusted Circle
is optional and managed under Settings → Security → Trusted Circle: a user who
does not configure Trusted Circle can still lock, unlock, and use the private
workspace after configuring and verifying their app PIN.

During first app-lock setup, the user may also provide an optional international
phone number for their registration profile. It is stored as unverified contact
information until a separate verification flow succeeds; existing accounts and
email authentication do not depend on it.

Settings → Security → Profile / Personal Information reads the same
`zenom_security_profiles.phone_e164` field, shows a masked value by default, and
requires an explicit reveal action to request the full value from the protected
backend. If migration `202610250015_emergency_recovery.sql` has not been
applied, the UI reports that dependency instead of claiming the number was
saved.

When adding a Trusted Circle contact (display name, email address, optional
unverified international phone number, and optional relationship label):
- If the intended email or discoverable phone matches an eligible registered
  Zenom account, Zenom creates a pending in-app Trusted Circle request that the
  recipient must explicitly accept while signed in to their own account.
- If an email address has no matching registered Zenom account, Zenom sends an
  invitation email with a hashed, expiring token when server-side email delivery
  (`ZENOM_EMAIL_FROM` + `ZENOM_EMAIL_API_KEY` or `ZENOM_ENABLE_SUPABASE_AUTH_INVITE=true`)
  and an allowed redirect URL (`ZENOM_TRUSTED_CIRCLE_INVITE_URL` or `ZENOM_WEB_ORIGIN`)
  are configured.
- Phone numbers are stored as unverified contact information (`phone_verified_at`
  remains `null`) for future SMS/WhatsApp verification phases and never prove
  account ownership.

Three consecutive failed PIN attempts or a manual emergency trigger create one
short-lived emergency event for that lockout episode. If no linked Trusted
Circle recipient exists, the event is recorded with `alert_status = 'no_eligible_contacts'`
without claiming any recipient was notified.

When an eligible linked Trusted Circle account exists and server email delivery
is configured, the same lock episode can issue a short-lived one-time recovery
code to that contact's email address. The code is bound to the current lock
event, stored only as a hash, rate-limited, attempt-limited, consumed once, and
never grants access to the owner's evidence or account credentials. If no contact
or delivery provider is available, lockdown remains active and the normal app
PIN remains the fallback after the lockout period.

After a successful PIN verification, the security function issues a short-lived
unlock token held only in client memory. The shared authenticated Edge Function
context requires that token for private case, evidence, storage, Legal
Navigator, account, and Drive operations; locking revokes it server-side when
the client can reach the backend. A browser tab, extension, developer tools,
device compromise, or operating-system compromise remains outside the app
lock's guarantees.

The OAuth start function accepts only an active administrator, creates a
short-lived single-use state, and sends the administrator to Google. The
callback exchanges the code server-side, stores credential metadata separately
from an AES-GCM encrypted refresh token, and keeps access tokens in memory only
for the current Edge Function invocation. No static `*_ACCESS_TOKEN` values
are read by the storage adapter. Tokens must never be returned by
`storage-status` or written to ordinary logs.

### Secure administrator bootstrap

The migration creates `public.google_drive_admins` with no `anon` or
`authenticated` table privileges and no self-service insert policy. After the
first intended administrator signs up through Supabase Auth, an operator must
call the one-time service-role-only bootstrap RPC with that user's UUID:

```sql
select public.zenom_bootstrap_google_drive_admin('AUTH_USER_UUID_FROM_THE_AUTH_USERS_TABLE');
```

The RPC rejects ordinary authenticated callers and closes permanently after the
first administrator row exists. Do not expose the service-role key or run this
bootstrap through the browser.
Deactivating the row blocks new authorization starts and causes an already
issued callback state to be rejected before the code exchange.

Deploy the functions with an authorized Supabase CLI/session:

```text
supabase functions deploy case-record
supabase functions deploy evidence
supabase functions deploy storage-status
supabase functions deploy evidence-action
supabase functions deploy google-drive-admin
supabase functions deploy google-drive-oauth-start
supabase functions deploy google-drive-oauth-callback
supabase functions deploy evidence-access
supabase functions deploy legal-navigator
supabase functions deploy security
```

## Storage consistency model

PostgreSQL is canonical. The provider object is not considered a successful
upload until the following sequence succeeds:

1. The authenticated user, case, incident, provider, account, filename, MIME,
   size, and SHA-256 are recorded in a pending metadata state.
2. The selected provider receives the original bytes at a stable evidence-scoped
   object reference.
3. The provider object bytes are read back and hashed; the actual byte length
   and SHA-256 are compared with the canonical upload bytes.
4. PostgreSQL is atomically marked `uploaded`.

If provider upload succeeds but metadata cannot be committed, the API returns
`reconciliation_required`, never `uploaded`. Retry and reconciliation can
repair a verified pending object. A provider failure becomes `upload_failed`.
Deletion similarly marks `deletion_pending`, deletes the selected provider
object, verifies it is absent, and only then marks metadata `deleted`.

The three destinations are intentionally not combined:

| Provider ID | Account/quota model | Default privacy state |
| --- | --- | --- |
| `supabase_storage` | Supabase project quota | Private; no external-consent checkbox |
| `google_drive_pro` | Independent Pro Drive account quota | Disabled unless server policy enables it; explicit per-upload consent required |
| `google_drive_plus` | Independent Plus Drive account quota | Disabled unless server policy enables it; explicit per-upload consent required |

No automatic fallback exists. A failed or unauthorized Google account does not
reroute an upload to the other Google account or to Supabase.

## Tests and checks

Run storage-provider and OAuth backend tests:

```text
npm test
```

Run the React production build:

```text
npm run build
```

The environment used for this implementation does not have `deno` or the
Supabase CLI, so Edge Function typecheck/deployment and live provider calls
could not be run here. The storage and OAuth primitives are tested with
synthetic data and deterministic mocks; a live Google authorization, token
refresh, Drive upload, duplicate lookup, deletion, and reconciliation still
require a configured Supabase project and must be verified without real user
evidence first.

The earlier standard-library tests remain runnable while the legacy foundation
is preserved:

```text
python -m unittest discover -s tests -v
```

## Security and privacy boundaries

- Evidence bytes are uploaded only after an authenticated Edge Function request.
- The browser receives only the public Supabase URL/anon key.
- The evidence bucket is private; no permanent public evidence URLs are made.
- Private storage routing is selected by backend policy and recorded in
  PostgreSQL. Users cannot choose an arbitrary provider from the browser.
- Drive routes require explicit external-processing consent and server-side
  policy authorization. Central Drive authorization additionally requires an
  active administrator and a server-side OAuth credential.
- OAuth state is hashed, short-lived, single-use, and never returned by the
  callback. Credential metadata and encrypted refresh-token material are
  separate RLS-protected tables; browser/session roles have no direct access.
- Authorized evidence retrieval is served through the protected
  `evidence-access` function and rechecks the provider bytes against the
  canonical SHA-256 and size before returning them.
- User evidence is not inserted into a legal corpus or used for model training
  by this implementation.
- Legal Navigator sends only an identifier-redacted research query to Tavily and
  uses a separate server-side source-inspection boundary; question-specific
  sources are never silently promoted into the approved corpus.
- Filename, MIME, and size validation occurs server-side; path traversal is
  reduced to a safe basename.
- Raw evidence is not written to routine operational logs.
- The current storage adapter uses memory for upload bytes during one request;
  durable encryption, retention controls, and a full OAuth token vault remain
  deployment responsibilities.

## Next bounded integrations

1. Apply and verify the OAuth/admin/retrieval migrations and Edge Functions in a
   synthetic Supabase project; no live deployment has been performed here.
2. Complete the operator-controlled Google OAuth bootstrap and verify Pro and
   Plus independently without real evidence.
3. Add original-versus-derived artifact processing and real multimodal extractors,
   preserving page/timestamp/offset provenance.
4. Resolve the NVIDIA hosted DeepSeek V4 Flash availability (or explicitly
   select and configure Groq), deploy the reviewed Edge Function, then verify
   grounded generation and strict citation validation without substituting an
   unapproved model.
5. Add audit, retention, trusted-circle permissions, export review, and deletion
   reconciliation before any external sharing workflow.

## License status

The repository still has no declared software license. Choose and add one
before redistribution or lawful reuse of any external reference code.
