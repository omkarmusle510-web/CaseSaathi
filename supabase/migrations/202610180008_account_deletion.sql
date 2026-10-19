-- Secure account deletion support.
--
-- Google Drive credentials are central/shared provider state, not rows owned by
-- the administrator who completed OAuth.  A departing administrator must not
-- revoke a credential or delete Drive objects that other accounts may use.
-- Keep the credential and encrypted refresh-token row, replace the departing
-- administrator's attribution with a reserved non-user UUID, and let an
-- operator explicitly disconnect or replace the shared provider later.  The
-- existing server-side credential adapter requires this metadata field to stay
-- non-null.  This is an honest retention limitation: account deletion does
-- not revoke provider-wide Google authorization.

alter table public.google_drive_credentials
  drop constraint if exists google_drive_credentials_authorized_by_fkey;

comment on column public.google_drive_credentials.authorized_by is
  'The administrator who last authorized this shared provider; 00000000-0000-0000-0000-000000000000 means that administrator was deleted and the shared credential was intentionally retained.';

create or replace function public.zenom_delete_account_data(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c_deleted_admin_sentinel constant uuid := '00000000-0000-0000-0000-000000000000';
  v_shared_credentials_retained bigint;
  v_oauth_states_deleted bigint;
  v_admin_rows_deleted bigint;
  v_derived_artifacts_deleted bigint;
  v_upload_attempts_deleted bigint;
  v_storage_objects_deleted bigint;
  v_evidence_deleted bigint;
  v_timeline_events_deleted bigint;
  v_incidents_deleted bigint;
  v_cases_deleted bigint;
  v_storage_accounts_deleted bigint;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service-role account deletion authorization required';
  end if;
  if p_user_id is null or not exists (select 1 from auth.users where id = p_user_id) then
    raise exception 'account deletion user must be an existing authenticated user';
  end if;

  -- Serialize repeated deletion requests for the same account.  The Edge
  -- Function has already removed provider objects before this transaction;
  -- this lock keeps the canonical database cleanup itself single-writer.
  perform pg_catalog.pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  -- These credentials are shared by the provider, so never delete their
  -- metadata or encrypted refresh-token material as part of one user's
  -- deletion.  Removing attribution also allows auth.users deletion while
  -- preserving the central authorization for remaining accounts.  The FK is
  -- intentionally absent because this row is shared provider metadata, not
  -- an ownership record; the sentinel also keeps the existing credential
  -- adapter's required non-null metadata contract intact.
  update public.google_drive_credentials
     set authorized_by = c_deleted_admin_sentinel,
         updated_at = now()
   where authorized_by = p_user_id;
  get diagnostics v_shared_credentials_retained = row_count;

  delete from public.google_drive_oauth_states
   where administrator_id = p_user_id;
  get diagnostics v_oauth_states_deleted = row_count;

  delete from public.google_drive_admins
   where user_id = p_user_id;
  get diagnostics v_admin_rows_deleted = row_count;

  -- Delete leaf rows explicitly so the result does not depend on auth.users
  -- cascades.  Every predicate is scoped to the verified account ID.
  delete from public.derived_artifacts
   where owner_id = p_user_id;
  get diagnostics v_derived_artifacts_deleted = row_count;

  delete from public.evidence_upload_attempts
   where owner_id = p_user_id;
  get diagnostics v_upload_attempts_deleted = row_count;

  delete from public.evidence_storage_objects
   where owner_id = p_user_id;
  get diagnostics v_storage_objects_deleted = row_count;

  delete from public.evidence
   where owner_id = p_user_id;
  get diagnostics v_evidence_deleted = row_count;

  delete from public.timeline_events
   where owner_id = p_user_id;
  get diagnostics v_timeline_events_deleted = row_count;

  delete from public.incidents
   where owner_id = p_user_id;
  get diagnostics v_incidents_deleted = row_count;

  delete from public.cases
   where owner_id = p_user_id;
  get diagnostics v_cases_deleted = row_count;

  delete from public.storage_accounts
   where owner_id = p_user_id;
  get diagnostics v_storage_accounts_deleted = row_count;

  return jsonb_build_object(
    'shared_google_drive_credentials_retained', v_shared_credentials_retained,
    'google_drive_oauth_states_deleted', v_oauth_states_deleted,
    'google_drive_admin_rows_deleted', v_admin_rows_deleted,
    'derived_artifacts_deleted', v_derived_artifacts_deleted,
    'evidence_upload_attempts_deleted', v_upload_attempts_deleted,
    'evidence_storage_objects_deleted', v_storage_objects_deleted,
    'evidence_deleted', v_evidence_deleted,
    'timeline_events_deleted', v_timeline_events_deleted,
    'incidents_deleted', v_incidents_deleted,
    'cases_deleted', v_cases_deleted,
    'storage_accounts_deleted', v_storage_accounts_deleted
  );
end;
$$;

revoke all on function public.zenom_delete_account_data(uuid) from public;
grant execute on function public.zenom_delete_account_data(uuid) to service_role;

comment on function public.zenom_delete_account_data(uuid) is
  'Service-role-only cleanup of one verified account; shared Google Drive credentials and encrypted token rows are intentionally retained.';
