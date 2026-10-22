# Zenom mobile

This directory contains the native Flutter client for the Zenom private workspace. It mirrors the reviewed desktop hierarchy and wording:

- Dashboard
- Evidence Vault
- 02 — Incident Timeline
- Zenom SafePath
- Complaint Builder
- Trusted Circle
- Privacy & Account
- Storage Administration

The client uses `supabase_flutter` for session/authentication and JSON Edge Function calls. Native evidence selection uses `file_picker`; verified evidence retrieval is saved with the platform file dialog. `geolocator` requests one location snapshot only after an explicit setup/consent action and uses only that prior permission at an emergency lockout; it does not run continuous tracking. `url_launcher` is used only for the server-returned Google Drive authorization URL and source links. There is no WebView and no direct NVIDIA/Groq call from the app.

## Notifications

The current implementation uses the authenticated in-app inbox only. No SMS,
WhatsApp, email, or push delivery is configured or claimed. A linked Trusted
Circle account reviews event-specific notifications after authenticating and
passing the app's existing access gates.

## Public configuration

No secrets are committed here. Supply only the public Supabase project URL and anon key at runtime:

```text
flutter run \\
  --dart-define=SUPABASE_URL=https://YOUR_PROJECT.supabase.co \\
  --dart-define=SUPABASE_ANON_KEY=YOUR_PUBLIC_ANON_KEY
```

The same two `--dart-define` values are required for release builds. The app intentionally does not accept service-role keys, Google client secrets, OAuth encryption keys, NVIDIA keys, or Groq keys. Those remain server-side Edge Function configuration.

If the values are omitted, the app starts in an explicit **Supabase not configured** state and does not create local mock case/evidence records.

## Auth redirect setup

Add this mobile redirect URI to the Supabase Dashboard under **Authentication → URL Configuration → Redirect URLs**:

```text
zenom://auth/callback
```

The app requests magic links with that redirect URI. Android declares the `zenom://auth/callback` intent filter in `android/app/src/main/AndroidManifest.xml`; iOS declares the `zenom` URL scheme in `ios/Runner/Info.plist`. These are placeholders for the native application identity and can be replaced with a registered production scheme after the app identifiers are finalized.

The Google Drive flow is different: the mobile app calls `google-drive-oauth-start`, receives a server-generated authorization URL, and opens it in the external browser. The callback remains the server-controlled Edge Function URL (`google-drive-oauth-callback`); the mobile app never sees or stores provider credentials.

## Backend expectations

The configured Supabase project must have the existing Zenom migrations and Edge Functions deployed. The mobile repository sends the same exact contracts as `src/lib/api.js`:

- `case-record`: `create_case`, `list_cases`, `get_workspace`, `get_case`, `create_incident`, `create_timeline_event`
- `evidence`: multipart `case_id`, optional `incident_id`, `external_processing_consent`, and `file`
- `evidence-access`: authenticated `GET` with `evidence_id`
- `evidence-action`: `delete` and `reconcile`
- `storage-status`: `status`
- `legal-navigator`: `query`, `jurisdiction`, `topic`, `topK`
- `google-drive-oauth-start`: `provider`
- `google-drive-admin`: `disconnect`, `provider`
  - `security`: mandatory PIN setup/verification, short-lived app unlock token, Trusted Circle account linking/revocation, manual emergency activation, emergency location status, and server-side lock revocation

RLS, ownership, and app-unlock-token checks remain backend responsibilities. The mobile UI hides privileged provider controls unless `storage-status` returns `adminCapability.allowed == true`, but the Edge Functions enforce that capability independently. Private functions reject a remembered Supabase session without the short-lived token issued after successful PIN verification.

## Checks

Run the following from `mobile/` after changing Flutter sources:

```text
flutter pub get
dart format lib
flutter analyze
flutter test
```
