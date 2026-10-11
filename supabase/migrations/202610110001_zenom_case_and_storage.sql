-- Zenom canonical metadata and private evidence storage.
-- Provider files are never the source of truth: PostgreSQL records the stable
-- evidence ID, selected account, object reference, hash, size, MIME type, and
-- status before an operation can be reported as complete.

create extension if not exists pgcrypto;

create table if not exists public.cases (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 240),
  description text not null default '' check (char_length(description) <= 20000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.incidents (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 240),
  description text not null default '' check (char_length(description) <= 20000),
  occurred_at timestamptz,
  occurrence_certainty text not null default 'uncertain' check (occurrence_certainty in ('confirmed', 'user_reported', 'uncertain')),
  created_at timestamptz not null default now()
);

create table if not exists public.timeline_events (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  incident_id uuid references public.incidents(id) on delete set null,
  owner_id uuid not null references auth.users(id) on delete cascade,
  label text not null check (char_length(label) between 1 and 240),
  happened_at timestamptz,
  certainty text not null default 'user_reported' check (certainty in ('metadata', 'user_reported', 'uncertain')),
  provenance jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.storage_accounts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  provider_id text not null check (provider_id in ('supabase_storage', 'google_drive_pro', 'google_drive_plus')),
  account_identifier text not null,
  authorization_status text not null default 'authorization_required' check (authorization_status in ('ready', 'authorization_required', 'disabled', 'error')),
  privacy_policy_id text not null default 'private-evidence-default',
  quota_snapshot jsonb,
  last_reconciled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, provider_id, account_identifier)
);

create table if not exists public.evidence (
  evidence_id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  case_id uuid not null references public.cases(id) on delete cascade,
  incident_id uuid references public.incidents(id) on delete set null,
  original_filename text not null check (char_length(original_filename) between 1 and 240),
  mime_type text not null check (char_length(mime_type) between 1 and 180),
  size_bytes bigint not null check (size_bytes >= 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  processing_status text not null default 'awaiting_processing' check (processing_status in ('imported', 'awaiting_processing', 'processing_succeeded', 'processing_failed', 'unsupported', 'provider_unavailable', 'user_review_required')),
  review_status text not null default 'user_review_required' check (review_status in ('user_review_required', 'approved', 'rejected')),
  storage_status text not null default 'pending_upload' check (storage_status in ('pending_upload', 'uploaded', 'already_exists', 'upload_failed', 'reconciliation_required', 'deletion_pending', 'deleted', 'deletion_failed')),
  event_time timestamptz,
  imported_at timestamptz not null default now(),
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.evidence_storage_objects (
  evidence_id uuid primary key references public.evidence(evidence_id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  storage_provider_id text not null check (storage_provider_id in ('supabase_storage', 'google_drive_pro', 'google_drive_plus')),
  storage_account_id text not null,
  provider_object_ref text not null,
  provider_object_version text,
  object_mime_type text not null,
  object_size_bytes bigint not null check (object_size_bytes >= 0),
  object_sha256 text not null check (object_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.evidence_upload_attempts (
  id uuid primary key default gen_random_uuid(),
  evidence_id uuid not null references public.evidence(evidence_id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  provider_id text not null,
  attempt_kind text not null check (attempt_kind in ('upload', 'retry', 'delete', 'reconcile')),
  outcome text not null,
  error_code text,
  created_at timestamptz not null default now()
);

create table if not exists public.derived_artifacts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  evidence_id uuid not null references public.evidence(evidence_id) on delete cascade,
  artifact_type text not null check (artifact_type in ('ocr_text', 'transcript', 'normalized_text', 'embedding', 'preview', 'summary', 'entity_candidates')),
  status text not null default 'awaiting_processing' check (status in ('awaiting_processing', 'processing', 'succeeded', 'failed', 'user_review_required')),
  artifact_hash text,
  provider_id text,
  provider_object_ref text,
  provenance jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists evidence_case_idx on public.evidence(case_id, created_at desc);
create index if not exists evidence_owner_idx on public.evidence(owner_id, created_at desc);
create index if not exists storage_status_idx on public.evidence(storage_status);
create index if not exists timeline_case_idx on public.timeline_events(case_id, happened_at, created_at);

alter table public.cases enable row level security;
alter table public.incidents enable row level security;
alter table public.timeline_events enable row level security;
alter table public.storage_accounts enable row level security;
alter table public.evidence enable row level security;
alter table public.evidence_storage_objects enable row level security;
alter table public.evidence_upload_attempts enable row level security;
alter table public.derived_artifacts enable row level security;

drop policy if exists cases_owner_all on public.cases;
create policy cases_owner_all on public.cases for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists incidents_owner_all on public.incidents;
create policy incidents_owner_all on public.incidents for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists timeline_owner_all on public.timeline_events;
create policy timeline_owner_all on public.timeline_events for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists storage_accounts_owner_all on public.storage_accounts;
create policy storage_accounts_owner_all on public.storage_accounts for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists evidence_owner_all on public.evidence;
create policy evidence_owner_all on public.evidence for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists storage_objects_owner_all on public.evidence_storage_objects;
create policy storage_objects_owner_all on public.evidence_storage_objects for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists upload_attempts_owner_all on public.evidence_upload_attempts;
create policy upload_attempts_owner_all on public.evidence_upload_attempts for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists derived_artifacts_owner_all on public.derived_artifacts;
create policy derived_artifacts_owner_all on public.derived_artifacts for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());

insert into storage.buckets (id, name, public)
values ('zenom-evidence', 'zenom-evidence', false)
on conflict (id) do update set public = false;

drop policy if exists zenom_evidence_read on storage.objects;
create policy zenom_evidence_read on storage.objects for select to authenticated
using (bucket_id = 'zenom-evidence' and (storage.foldername(name))[1] = (auth.uid())::text);
drop policy if exists zenom_evidence_insert on storage.objects;
create policy zenom_evidence_insert on storage.objects for insert to authenticated
with check (bucket_id = 'zenom-evidence' and (storage.foldername(name))[1] = (auth.uid())::text);
drop policy if exists zenom_evidence_update on storage.objects;
create policy zenom_evidence_update on storage.objects for update to authenticated
using (bucket_id = 'zenom-evidence' and (storage.foldername(name))[1] = (auth.uid())::text)
with check (bucket_id = 'zenom-evidence' and (storage.foldername(name))[1] = (auth.uid())::text);
drop policy if exists zenom_evidence_delete on storage.objects;
create policy zenom_evidence_delete on storage.objects for delete to authenticated
using (bucket_id = 'zenom-evidence' and (storage.foldername(name))[1] = (auth.uid())::text);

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
declare existing public.evidence%rowtype; object public.evidence_storage_objects%rowtype; result_kind text;
begin
  if auth.uid() is null or auth.uid() <> p_user_id then raise exception 'owner authorization required'; end if;
  if not exists (select 1 from public.cases where id = p_case_id and owner_id = p_user_id) then raise exception 'case ownership check failed'; end if;
  if p_incident_id is not null and not exists (select 1 from public.incidents where id = p_incident_id and case_id = p_case_id and owner_id = p_user_id) then raise exception 'incident ownership check failed'; end if;
  -- A retry from the UI may arrive with a new request ID. A same-case,
  -- same-provider, same-hash object is the idempotent duplicate instead of a
  -- second copy. The existing stable evidence ID remains canonical.
  select e.* into existing
    from public.evidence e
    join public.evidence_storage_objects o on o.evidence_id = e.evidence_id
   where e.owner_id = p_user_id and e.case_id = p_case_id and e.sha256 = p_sha256 and e.size_bytes = p_size_bytes
     and e.storage_status in ('uploaded', 'already_exists')
     and o.storage_provider_id = p_provider_id and o.storage_account_id = p_storage_account_id
   order by e.created_at asc limit 1;
  if found then
    select * into object from public.evidence_storage_objects where evidence_id = existing.evidence_id;
    return jsonb_build_object('kind', 'already_uploaded', 'evidence_id', existing.evidence_id, 'owner_id', existing.owner_id, 'case_id', existing.case_id, 'incident_id', existing.incident_id, 'original_filename', existing.original_filename, 'mime_type', existing.mime_type, 'size_bytes', existing.size_bytes, 'sha256', existing.sha256, 'storage_provider_id', object.storage_provider_id, 'storage_account_id', object.storage_account_id, 'provider_object_ref', object.provider_object_ref, 'storage_status', existing.storage_status);
  end if;
  select * into existing from public.evidence where evidence_id = p_evidence_id;
  if found then
    select * into object from public.evidence_storage_objects where evidence_id = p_evidence_id;
    if existing.owner_id <> p_user_id or existing.sha256 <> p_sha256 or existing.size_bytes <> p_size_bytes or object.storage_provider_id <> p_provider_id or object.storage_account_id <> p_storage_account_id then
      return jsonb_build_object('kind', 'conflict', 'evidence_id', existing.evidence_id, 'owner_id', existing.owner_id, 'case_id', existing.case_id, 'original_filename', existing.original_filename, 'mime_type', existing.mime_type, 'size_bytes', existing.size_bytes, 'sha256', existing.sha256, 'storage_provider_id', object.storage_provider_id, 'storage_account_id', object.storage_account_id, 'provider_object_ref', object.provider_object_ref, 'storage_status', existing.storage_status);
    end if;
    if existing.storage_status in ('uploaded', 'already_exists') then result_kind := 'already_uploaded'; else result_kind := 'retry'; end if;
    update public.evidence set storage_status = 'pending_upload' where evidence_id = p_evidence_id;
    update public.evidence_storage_objects set provider_object_ref = p_object_ref, updated_at = now() where evidence_id = p_evidence_id;
  else
    insert into public.evidence (evidence_id, owner_id, case_id, incident_id, original_filename, mime_type, size_bytes, sha256, storage_status) values (p_evidence_id, p_user_id, p_case_id, p_incident_id, p_filename, p_mime_type, p_size_bytes, p_sha256, 'pending_upload');
    insert into public.evidence_storage_objects (evidence_id, owner_id, storage_provider_id, storage_account_id, provider_object_ref, object_mime_type, object_size_bytes, object_sha256) values (p_evidence_id, p_user_id, p_provider_id, p_storage_account_id, p_object_ref, p_mime_type, p_size_bytes, p_sha256);
    result_kind := 'new';
  end if;
  insert into public.evidence_upload_attempts (evidence_id, owner_id, provider_id, attempt_kind, outcome) values (p_evidence_id, p_user_id, p_provider_id, case when result_kind = 'retry' then 'retry' else 'upload' end, 'started');
  return jsonb_build_object('kind', result_kind, 'evidence_id', p_evidence_id, 'owner_id', p_user_id, 'case_id', p_case_id, 'incident_id', p_incident_id, 'original_filename', p_filename, 'mime_type', p_mime_type, 'size_bytes', p_size_bytes, 'sha256', p_sha256, 'storage_provider_id', p_provider_id, 'storage_account_id', p_storage_account_id, 'provider_object_ref', p_object_ref, 'storage_status', 'pending_upload');
end;
$$;

create or replace function public.zenom_mark_evidence_uploaded(p_evidence_id uuid, p_provider_id text, p_storage_account_id text, p_object_ref text, p_size_bytes bigint, p_mime_type text, p_sha256 text, p_version text) returns void language plpgsql security invoker set search_path = public as $$
begin
  update public.evidence e set storage_status = 'uploaded', processing_status = 'imported' where e.evidence_id = p_evidence_id and e.owner_id = auth.uid() and e.sha256 = p_sha256 and e.size_bytes = p_size_bytes;
  if not found then raise exception 'evidence metadata verification failed'; end if;
  update public.evidence_storage_objects set storage_provider_id = p_provider_id, storage_account_id = p_storage_account_id, provider_object_ref = p_object_ref, provider_object_version = p_version, object_mime_type = p_mime_type, object_size_bytes = p_size_bytes, object_sha256 = p_sha256, updated_at = now() where evidence_id = p_evidence_id and owner_id = auth.uid();
  if not found then raise exception 'evidence storage metadata verification failed'; end if;
  insert into public.evidence_upload_attempts (evidence_id, owner_id, provider_id, attempt_kind, outcome) values (p_evidence_id, auth.uid(), p_provider_id, 'upload', 'verified');
end;
$$;

create or replace function public.zenom_mark_evidence_upload_failed(p_evidence_id uuid, p_error_code text) returns void language plpgsql security invoker set search_path = public as $$ begin update public.evidence set storage_status = 'upload_failed' where evidence_id = p_evidence_id and owner_id = auth.uid(); if not found then raise exception 'evidence failure state not found'; end if; update public.evidence_upload_attempts set outcome = 'failed', error_code = p_error_code where id = (select id from public.evidence_upload_attempts where evidence_id = p_evidence_id and owner_id = auth.uid() order by created_at desc limit 1); end; $$;
create or replace function public.zenom_mark_evidence_reconciliation_required(p_evidence_id uuid, p_error_code text) returns void language plpgsql security invoker set search_path = public as $$ begin update public.evidence set storage_status = 'reconciliation_required' where evidence_id = p_evidence_id and owner_id = auth.uid(); if not found then raise exception 'evidence reconciliation state not found'; end if; update public.evidence_upload_attempts set outcome = 'reconciliation_required', error_code = p_error_code where id = (select id from public.evidence_upload_attempts where evidence_id = p_evidence_id and owner_id = auth.uid() order by created_at desc limit 1); end; $$;

create or replace function public.zenom_begin_evidence_delete(p_evidence_id uuid) returns jsonb language plpgsql security invoker set search_path = public as $$
declare e public.evidence%rowtype; o public.evidence_storage_objects%rowtype;
begin
  select * into e from public.evidence where evidence_id = p_evidence_id and owner_id = auth.uid(); if not found then raise exception 'evidence not found'; end if;
  select * into o from public.evidence_storage_objects where evidence_id = p_evidence_id and owner_id = auth.uid();
  if not found then raise exception 'evidence storage object metadata not found'; end if;
  update public.evidence set storage_status = 'deletion_pending' where evidence_id = p_evidence_id;
  return jsonb_build_object('evidence_id', e.evidence_id, 'owner_id', e.owner_id, 'case_id', e.case_id, 'incident_id', e.incident_id, 'original_filename', e.original_filename, 'mime_type', e.mime_type, 'size_bytes', e.size_bytes, 'sha256', e.sha256, 'storage_provider_id', o.storage_provider_id, 'storage_account_id', o.storage_account_id, 'provider_object_ref', o.provider_object_ref, 'storage_status', 'deletion_pending');
end; $$;
create or replace function public.zenom_mark_evidence_deleted(p_evidence_id uuid) returns void language plpgsql security invoker set search_path = public as $$ begin update public.evidence set storage_status = 'deleted', deleted_at = now() where evidence_id = p_evidence_id and owner_id = auth.uid(); if not found then raise exception 'evidence delete state not found'; end if; end; $$;
create or replace function public.zenom_mark_evidence_delete_failed(p_evidence_id uuid, p_error_code text) returns void language plpgsql security invoker set search_path = public as $$ begin update public.evidence set storage_status = 'deletion_failed' where evidence_id = p_evidence_id and owner_id = auth.uid(); if not found then raise exception 'evidence deletion failure state not found'; end if; end; $$;
