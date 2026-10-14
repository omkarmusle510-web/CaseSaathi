-- Forward-only hardening for the case workflow and storage state machine.
-- Existing evidence IDs and provider objects remain canonical; retries reuse a
-- matching non-terminal record instead of creating another pending record.

drop policy if exists incidents_owner_all on public.incidents;
create policy incidents_owner_all on public.incidents
  for all using (owner_id = auth.uid())
  with check (
    owner_id = auth.uid()
    and exists (select 1 from public.cases c where c.id = public.incidents.case_id and c.owner_id = auth.uid())
  );

drop policy if exists timeline_owner_all on public.timeline_events;
create policy timeline_owner_all on public.timeline_events
  for all using (owner_id = auth.uid())
  with check (
    owner_id = auth.uid()
    and exists (select 1 from public.cases c where c.id = public.timeline_events.case_id and c.owner_id = auth.uid())
    and (public.timeline_events.incident_id is null or exists (
      select 1 from public.incidents i
      where i.id = public.timeline_events.incident_id and i.case_id = public.timeline_events.case_id and i.owner_id = auth.uid()
    ))
  );

drop policy if exists evidence_owner_all on public.evidence;
create policy evidence_owner_all on public.evidence
  for all using (owner_id = auth.uid())
  with check (
    owner_id = auth.uid()
    and exists (select 1 from public.cases c where c.id = public.evidence.case_id and c.owner_id = auth.uid())
    and (public.evidence.incident_id is null or exists (
      select 1 from public.incidents i
      where i.id = public.evidence.incident_id and i.case_id = public.evidence.case_id and i.owner_id = auth.uid()
    ))
  );

drop policy if exists storage_objects_owner_all on public.evidence_storage_objects;
create policy storage_objects_owner_all on public.evidence_storage_objects
  for all using (owner_id = auth.uid())
  with check (
    owner_id = auth.uid()
    and exists (select 1 from public.evidence e where e.evidence_id = public.evidence_storage_objects.evidence_id and e.owner_id = auth.uid())
  );

create or replace function public.zenom_touch_case_updated_at()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    update public.cases set updated_at = now() where id = old.case_id;
    return old;
  end if;
  update public.cases set updated_at = now() where id = new.case_id;
  return new;
end;
$$;

drop trigger if exists incidents_touch_case_updated_at on public.incidents;
create trigger incidents_touch_case_updated_at
  after insert or update or delete on public.incidents
  for each row execute function public.zenom_touch_case_updated_at();

drop trigger if exists timeline_touch_case_updated_at on public.timeline_events;
create trigger timeline_touch_case_updated_at
  after insert or update or delete on public.timeline_events
  for each row execute function public.zenom_touch_case_updated_at();

drop trigger if exists evidence_touch_case_updated_at on public.evidence;
create trigger evidence_touch_case_updated_at
  after insert or update or delete on public.evidence
  for each row execute function public.zenom_touch_case_updated_at();

create or replace function public.zenom_begin_evidence_upload(
  p_evidence_id uuid,
  p_user_id uuid,
  p_case_id uuid,
  p_incident_id uuid,
  p_filename text,
  p_mime_type text,
  p_size_bytes bigint,
  p_sha256 text,
  p_provider_id text,
  p_storage_account_id text,
  p_object_ref text
) returns jsonb language plpgsql security invoker set search_path = public as $$
declare
  existing public.evidence%rowtype;
  object public.evidence_storage_objects%rowtype;
  result_kind text;
begin
  if auth.uid() is null or auth.uid() <> p_user_id then raise exception 'owner authorization required'; end if;
  if not exists (select 1 from public.cases where id = p_case_id and owner_id = p_user_id) then raise exception 'case ownership check failed'; end if;
  if p_incident_id is not null and not exists (
    select 1 from public.incidents where id = p_incident_id and case_id = p_case_id and owner_id = p_user_id
  ) then raise exception 'incident ownership check failed'; end if;

  -- Serialize the same-user/case/content/provider fingerprint so two browser
  -- retries cannot both create a fresh evidence row before either can see the
  -- other's pending record.
  perform pg_advisory_xact_lock(hashtextextended(
    concat_ws(':', p_user_id::text, p_case_id::text, p_sha256, p_size_bytes::text, p_provider_id, p_storage_account_id),
    0
  ));

  -- An uploaded duplicate is idempotent and retains the original evidence ID.
  select e.* into existing
    from public.evidence e
    join public.evidence_storage_objects o on o.evidence_id = e.evidence_id
   where e.owner_id = p_user_id and e.case_id = p_case_id
     and e.sha256 = p_sha256 and e.size_bytes = p_size_bytes
     and e.storage_status in ('uploaded', 'already_exists')
     and o.storage_provider_id = p_provider_id and o.storage_account_id = p_storage_account_id
   order by e.created_at asc
   limit 1;
  if found then
    select * into object from public.evidence_storage_objects where evidence_id = existing.evidence_id;
    return jsonb_build_object(
      'kind', 'already_uploaded', 'evidence_id', existing.evidence_id,
      'owner_id', existing.owner_id, 'case_id', existing.case_id, 'incident_id', existing.incident_id,
      'original_filename', existing.original_filename, 'mime_type', existing.mime_type,
      'size_bytes', existing.size_bytes, 'sha256', existing.sha256,
      'storage_provider_id', object.storage_provider_id, 'storage_account_id', object.storage_account_id,
      'provider_object_ref', object.provider_object_ref, 'storage_status', existing.storage_status
    );
  end if;

  -- A retry with a new request UUID reuses an existing non-terminal record.
  -- The provider object reference is deliberately left unchanged so a prior
  -- verified object is never orphaned by a browser retry.
  select e.* into existing
    from public.evidence e
    join public.evidence_storage_objects o on o.evidence_id = e.evidence_id
   where e.owner_id = p_user_id and e.case_id = p_case_id
     and e.sha256 = p_sha256 and e.size_bytes = p_size_bytes
     and e.storage_status in ('pending_upload', 'upload_failed', 'reconciliation_required')
     and o.storage_provider_id = p_provider_id and o.storage_account_id = p_storage_account_id
   order by e.created_at asc
   limit 1;
  if found then
    select * into object from public.evidence_storage_objects where evidence_id = existing.evidence_id;
    update public.evidence set storage_status = 'pending_upload' where evidence_id = existing.evidence_id;
    insert into public.evidence_upload_attempts (evidence_id, owner_id, provider_id, attempt_kind, outcome)
      values (existing.evidence_id, p_user_id, p_provider_id, 'retry', 'started');
    return jsonb_build_object(
      'kind', 'retry', 'evidence_id', existing.evidence_id,
      'owner_id', existing.owner_id, 'case_id', existing.case_id, 'incident_id', existing.incident_id,
      'original_filename', existing.original_filename, 'mime_type', existing.mime_type,
      'size_bytes', existing.size_bytes, 'sha256', existing.sha256,
      'storage_provider_id', object.storage_provider_id, 'storage_account_id', object.storage_account_id,
      'provider_object_ref', object.provider_object_ref, 'storage_status', 'pending_upload'
    );
  end if;

  select * into existing from public.evidence where evidence_id = p_evidence_id;
  if found then
    select * into object from public.evidence_storage_objects where evidence_id = p_evidence_id;
    if existing.owner_id <> p_user_id
       or existing.sha256 <> p_sha256
       or existing.size_bytes <> p_size_bytes
       or object.evidence_id is null
       or object.storage_provider_id <> p_provider_id
       or object.storage_account_id <> p_storage_account_id then
      return jsonb_build_object(
        'kind', 'conflict', 'evidence_id', existing.evidence_id,
        'owner_id', existing.owner_id, 'case_id', existing.case_id,
        'original_filename', existing.original_filename, 'mime_type', existing.mime_type,
        'size_bytes', existing.size_bytes, 'sha256', existing.sha256,
        'storage_provider_id', object.storage_provider_id, 'storage_account_id', object.storage_account_id,
        'provider_object_ref', object.provider_object_ref, 'storage_status', existing.storage_status
      );
    end if;
    if existing.storage_status in ('deleted', 'deletion_pending', 'deletion_failed') then
      return jsonb_build_object(
        'kind', 'conflict', 'evidence_id', existing.evidence_id,
        'owner_id', existing.owner_id, 'case_id', existing.case_id,
        'original_filename', existing.original_filename, 'mime_type', existing.mime_type,
        'size_bytes', existing.size_bytes, 'sha256', existing.sha256,
        'storage_provider_id', object.storage_provider_id, 'storage_account_id', object.storage_account_id,
        'provider_object_ref', object.provider_object_ref, 'storage_status', existing.storage_status
      );
    end if;
    if existing.storage_status in ('uploaded', 'already_exists') then result_kind := 'already_uploaded'; else result_kind := 'retry'; end if;
    update public.evidence set storage_status = 'pending_upload' where evidence_id = p_evidence_id;
    insert into public.evidence_upload_attempts (evidence_id, owner_id, provider_id, attempt_kind, outcome)
      values (p_evidence_id, p_user_id, p_provider_id, case when result_kind = 'retry' then 'retry' else 'upload' end, 'started');
    return jsonb_build_object(
      'kind', result_kind, 'evidence_id', existing.evidence_id,
      'owner_id', existing.owner_id, 'case_id', existing.case_id, 'incident_id', existing.incident_id,
      'original_filename', existing.original_filename, 'mime_type', existing.mime_type,
      'size_bytes', existing.size_bytes, 'sha256', existing.sha256,
      'storage_provider_id', object.storage_provider_id, 'storage_account_id', object.storage_account_id,
      'provider_object_ref', object.provider_object_ref, 'storage_status', 'pending_upload'
    );
  end if;

  insert into public.evidence (
    evidence_id, owner_id, case_id, incident_id, original_filename, mime_type,
    size_bytes, sha256, storage_status
  ) values (
    p_evidence_id, p_user_id, p_case_id, p_incident_id, p_filename, p_mime_type,
    p_size_bytes, p_sha256, 'pending_upload'
  );
  insert into public.evidence_storage_objects (
    evidence_id, owner_id, storage_provider_id, storage_account_id, provider_object_ref,
    object_mime_type, object_size_bytes, object_sha256
  ) values (
    p_evidence_id, p_user_id, p_provider_id, p_storage_account_id, p_object_ref,
    p_mime_type, p_size_bytes, p_sha256
  );
  insert into public.evidence_upload_attempts (evidence_id, owner_id, provider_id, attempt_kind, outcome)
    values (p_evidence_id, p_user_id, p_provider_id, 'upload', 'started');
  return jsonb_build_object(
    'kind', 'new', 'evidence_id', p_evidence_id, 'owner_id', p_user_id,
    'case_id', p_case_id, 'incident_id', p_incident_id, 'original_filename', p_filename,
    'mime_type', p_mime_type, 'size_bytes', p_size_bytes, 'sha256', p_sha256,
    'storage_provider_id', p_provider_id, 'storage_account_id', p_storage_account_id,
    'provider_object_ref', p_object_ref, 'storage_status', 'pending_upload'
  );
end;
$$;

create or replace function public.zenom_mark_evidence_uploaded(
  p_evidence_id uuid,
  p_provider_id text,
  p_storage_account_id text,
  p_object_ref text,
  p_size_bytes bigint,
  p_mime_type text,
  p_sha256 text,
  p_version text
) returns void language plpgsql security invoker set search_path = public as $$
begin
  update public.evidence e
     set storage_status = 'uploaded', processing_status = 'imported'
   where e.evidence_id = p_evidence_id
     and e.owner_id = auth.uid()
     and e.sha256 = p_sha256
     and e.size_bytes = p_size_bytes
     and e.storage_status in ('pending_upload', 'upload_failed', 'reconciliation_required', 'already_exists');
  if not found then raise exception 'evidence metadata verification failed'; end if;
  update public.evidence_storage_objects
     set storage_provider_id = p_provider_id,
         storage_account_id = p_storage_account_id,
         provider_object_ref = p_object_ref,
         provider_object_version = p_version,
         object_mime_type = p_mime_type,
         object_size_bytes = p_size_bytes,
         object_sha256 = p_sha256,
         updated_at = now()
   where evidence_id = p_evidence_id and owner_id = auth.uid();
  if not found then raise exception 'evidence storage metadata verification failed'; end if;
  insert into public.evidence_upload_attempts (evidence_id, owner_id, provider_id, attempt_kind, outcome)
    values (p_evidence_id, auth.uid(), p_provider_id, 'upload', 'verified');
end;
$$;

create or replace function public.zenom_begin_evidence_delete(p_evidence_id uuid)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare
  e public.evidence%rowtype;
  o public.evidence_storage_objects%rowtype;
begin
  select * into e
    from public.evidence
   where evidence_id = p_evidence_id and owner_id = auth.uid()
   for update;
  if not found then raise exception 'evidence not found'; end if;
  select * into o from public.evidence_storage_objects where evidence_id = p_evidence_id and owner_id = auth.uid();
  if not found then raise exception 'evidence storage object metadata not found'; end if;
  if e.storage_status not in ('deleted', 'deletion_pending') then
    update public.evidence set storage_status = 'deletion_pending' where evidence_id = p_evidence_id;
    e.storage_status := 'deletion_pending';
  end if;
  return jsonb_build_object(
    'evidence_id', e.evidence_id, 'owner_id', e.owner_id, 'case_id', e.case_id,
    'incident_id', e.incident_id, 'original_filename', e.original_filename, 'mime_type', e.mime_type,
    'size_bytes', e.size_bytes, 'sha256', e.sha256, 'storage_provider_id', o.storage_provider_id,
    'storage_account_id', o.storage_account_id, 'provider_object_ref', o.provider_object_ref,
    'storage_status', e.storage_status
  );
end;
$$;

create or replace function public.zenom_mark_evidence_deleted(p_evidence_id uuid)
returns void language plpgsql security invoker set search_path = public as $$
begin
  update public.evidence
     set storage_status = 'deleted', deleted_at = coalesce(deleted_at, now())
   where evidence_id = p_evidence_id and owner_id = auth.uid();
  if not found then raise exception 'evidence delete state not found'; end if;
end;
$$;

create or replace function public.zenom_mark_evidence_delete_failed(p_evidence_id uuid, p_error_code text)
returns void language plpgsql security invoker set search_path = public as $$
begin
  update public.evidence set storage_status = 'deletion_failed'
   where evidence_id = p_evidence_id and owner_id = auth.uid();
  if not found then raise exception 'evidence deletion failure state not found'; end if;
  update public.evidence_upload_attempts
     set outcome = 'failed', error_code = p_error_code
   where id = (
     select id from public.evidence_upload_attempts
      where evidence_id = p_evidence_id and owner_id = auth.uid()
      order by created_at desc limit 1
   );
end;
$$;

create or replace function public.zenom_disconnect_google_drive_provider(p_provider_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.google_drive_admins
     where user_id = auth.uid() and active = true
  ) then
    raise exception 'active administrator authorization required';
  end if;
  if p_provider_id not in ('google_drive_pro', 'google_drive_plus') then
    raise exception 'unsupported Google Drive provider';
  end if;
  delete from public.google_drive_oauth_tokens token
   using public.google_drive_credentials credential
   where token.credential_id = credential.id and credential.provider_id = p_provider_id;
  update public.google_drive_credentials
     set authorization_status = 'disabled',
         refresh_token_present = false,
         access_token_expires_at = null,
         updated_at = now()
   where provider_id = p_provider_id;
end;
$$;

revoke all on function public.zenom_disconnect_google_drive_provider(text) from public;
grant execute on function public.zenom_disconnect_google_drive_provider(text) to authenticated;
