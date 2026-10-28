# Database and Supabase

Supabase is the supported backend boundary:

- Auth provides the browser/mobile session.
- PostgreSQL stores cases, incidents, timeline events, evidence metadata,
  provider objects, security profiles, Trusted Circle links, and notifications.
- RLS policies scope ordinary table access to the authenticated owner or an
  accepted recipient where explicitly defined.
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
target project before applying migrations or deploying functions.

## Important boundaries

`202610110001_zenom_case_and_storage.sql` establishes canonical case/evidence
records, storage objects, upload attempts, derived-artifact placeholders, and
owner policies. Later migrations add Drive OAuth, Legal Navigator provenance,
app lock, Trusted Circle, notification inboxes, recovery, and unlock expiry.

`202610210012_notification_channels.sql` creates in-app notification rows and
an `in_app` notification job model. It does not configure SMS, WhatsApp, push,
or email emergency delivery.

The one-time Google Drive administrator bootstrap is service-role-only. Never
run it from the browser.
