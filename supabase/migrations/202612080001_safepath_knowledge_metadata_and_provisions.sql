-- CaseSaathi SafePath Phase 1 + Phase 2: Additive knowledge metadata,
-- provision-level legal storage, chunk linkage, and research run telemetry.
--
-- Strictly additive migration:
-- - Preserves all existing columns, 2048-dim vector(2048) schema, HNSW/GIN
--   indexes, and existing query_kind constraints.
-- - Never deletes or drops historical legal versions.

-- 1. Extend public.knowledge_documents with authority, source tier, statutory
--    identifiers, commencement/validity, review/OCR status, and supersession.
alter table public.knowledge_documents
  add column if not exists authority_name text,
  add column if not exists source_tier text not null default 'curated_official',
  add column if not exists act_number text,
  add column if not exists notification_number text,
  add column if not exists enactment_date date,
  add column if not exists effective_from date,
  add column if not exists effective_to date,
  add column if not exists commencement_status text not null default 'unknown',
  add column if not exists territorial_scope text,
  add column if not exists language text not null default 'en',
  add column if not exists last_verified_at timestamptz,
  add column if not exists review_status text not null default 'pending_review',
  add column if not exists ocr_status text not null default 'not_required',
  add column if not exists superseded_by_document_id uuid references public.knowledge_documents(id) on delete set null,
  add column if not exists supersedes_document_key text,
  add column if not exists related_document_keys text[] not null default '{}',
  add column if not exists audience_scope text not null default 'general_public',
  add column if not exists is_active boolean not null default true;

-- Backfill pre-existing internal guidance rows before enforcing constraints.
update public.knowledge_documents
   set source_tier = 'internal_guidance'
 where verification_status = 'verified_internal'
   and source_tier = 'curated_official';

-- Widen document_type check constraint additively while preserving all legacy values.
do $$
declare
  rec record;
begin
  for rec in
    select c.conname
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'knowledge_documents'
       and c.contype = 'c'
       and (
         c.conname = 'knowledge_documents_document_type_check'
         or pg_get_constraintdef(c.oid) ~ '\mdocument_type\M'
       )
  loop
    execute format('alter table public.knowledge_documents drop constraint if exists %I', rec.conname);
  end loop;
end
$$;

alter table public.knowledge_documents
  add constraint knowledge_documents_document_type_check
  check (document_type in (
    'legislation',
    'rule',
    'corrigendum',
    'notification',
    'commencement_notification',
    'direction',
    'advisory',
    'judgment',
    'legal_aid_guidance',
    'reporting_guidance',
    'emergency_guidance',
    'faq',
    'zenom_guidance',
    'internal_guidance'
  ));

do $$
begin
  if not exists (
    select 1
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'knowledge_documents'
       and c.conname = 'knowledge_documents_source_tier_check'
  ) then
    alter table public.knowledge_documents
      add constraint knowledge_documents_source_tier_check
      check (source_tier in ('curated_official', 'live_official', 'secondary_context', 'internal_guidance'));
  end if;

  if not exists (
    select 1
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'knowledge_documents'
       and c.conname = 'knowledge_documents_commencement_status_check'
  ) then
    alter table public.knowledge_documents
      add constraint knowledge_documents_commencement_status_check
      check (commencement_status in (
        'in_force',
        'partially_commenced',
        'future_commencement',
        'superseded',
        'repealed',
        'guidance_active',
        'unknown'
      ));
  end if;

  if not exists (
    select 1
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'knowledge_documents'
       and c.conname = 'knowledge_documents_review_status_check'
  ) then
    alter table public.knowledge_documents
      add constraint knowledge_documents_review_status_check
      check (review_status in ('verified', 'needs_manual_review', 'pending_review', 'deprecated'));
  end if;

  if not exists (
    select 1
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'knowledge_documents'
       and c.conname = 'knowledge_documents_ocr_status_check'
  ) then
    alter table public.knowledge_documents
      add constraint knowledge_documents_ocr_status_check
      check (ocr_status in ('not_required', 'native_complete', 'ocr_applied', 'ocr_low_confidence', 'ocr_failed'));
  end if;
end
$$;

create index if not exists knowledge_documents_active_tier_idx
  on public.knowledge_documents (is_active, source_tier, jurisdiction, commencement_status);

create index if not exists knowledge_documents_superseded_by_idx
  on public.knowledge_documents (superseded_by_document_id)
  where superseded_by_document_id is not null;

-- 2. Create public.legal_provisions for structured sections, subsections,
--    provisos, explanations, illustrations, and provision-level commencement.
create table if not exists public.legal_provisions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.knowledge_documents(id) on delete cascade,
  act_key text not null,
  provision_type text not null,
  provision_number text not null,
  subsection_number text,
  clause_number text,
  parent_provision_id uuid references public.legal_provisions(id) on delete set null,
  chapter_number text,
  heading text,
  provision_text text not null,
  proviso_text text,
  explanation_text text,
  illustration_text text,
  amendment_notes text,
  jurisdiction text not null,
  source_url text not null,
  page_start integer,
  page_end integer,
  publication_date date,
  effective_from date,
  effective_to date,
  commencement_status text not null default 'unknown',
  commencement_notification text,
  version text not null default '1',
  content_hash text not null,
  provision_key text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  search_vector tsvector generated always as (
    setweight(to_tsvector('simple', coalesce(act_key, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(provision_number, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(subsection_number, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(heading, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(provision_text, '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(proviso_text, '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(explanation_text, '')), 'C') ||
    setweight(to_tsvector('simple', coalesce(illustration_text, '')), 'C') ||
    setweight(to_tsvector('simple', coalesce(amendment_notes, '')), 'D')
  ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$
begin
  if not exists (
    select 1
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'legal_provisions'
       and c.conname = 'legal_provisions_commencement_status_check'
  ) then
    alter table public.legal_provisions
      add constraint legal_provisions_commencement_status_check
      check (commencement_status in (
        'in_force',
        'partially_commenced',
        'future_commencement',
        'superseded',
        'repealed',
        'guidance_active',
        'unknown'
      ));
  end if;
end
$$;

create unique index if not exists legal_provisions_version_uidx
  on public.legal_provisions (
    document_id,
    act_key,
    provision_type,
    provision_number,
    coalesce(subsection_number, ''),
    coalesce(clause_number, ''),
    content_hash
  );

create unique index if not exists legal_provisions_provision_key_uidx
  on public.legal_provisions (provision_key);

create index if not exists legal_provisions_act_number_idx
  on public.legal_provisions (act_key, provision_number);

create index if not exists legal_provisions_parent_idx
  on public.legal_provisions (parent_provision_id);

create index if not exists legal_provisions_validity_idx
  on public.legal_provisions (effective_from, effective_to, commencement_status);

create index if not exists legal_provisions_search_idx
  on public.legal_provisions using gin (search_vector);

create index if not exists legal_provisions_jurisdiction_idx
  on public.legal_provisions (jurisdiction);

create index if not exists legal_provisions_document_idx
  on public.legal_provisions (document_id, provision_number);

create or replace function public.safepath_set_legal_provision_key()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.provision_key := encode(
    sha256(
      convert_to(
        jsonb_build_array(
          new.document_id::text,
          new.act_key,
          new.provision_type,
          new.provision_number,
          coalesce(new.subsection_number, ''),
          coalesce(new.clause_number, ''),
          new.content_hash
        )::text,
        'UTF8'
      )
    ),
    'hex'
  );
  return new;
end;
$$;

drop trigger if exists legal_provisions_a_set_provision_key on public.legal_provisions;
create trigger legal_provisions_a_set_provision_key
  before insert or update on public.legal_provisions
  for each row execute function public.safepath_set_legal_provision_key();

create or replace function public.safepath_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists legal_provisions_touch_updated_at on public.legal_provisions;
create trigger legal_provisions_touch_updated_at
  before update on public.legal_provisions
  for each row execute function public.safepath_touch_updated_at();

alter table public.legal_provisions enable row level security;

revoke all on table public.legal_provisions from public, anon, authenticated;

grant usage on schema public to service_role;
grant select, insert, update on table public.legal_provisions to service_role;

-- 3. Extend public.knowledge_chunks additively (keep embedding vector(2048) &
--    all existing HNSW/GIN indexes untouched).
alter table public.knowledge_chunks
  add column if not exists provision_id uuid references public.legal_provisions(id) on delete set null,
  add column if not exists subsection_ref text,
  add column if not exists clause_ref text,
  add column if not exists has_proviso boolean not null default false,
  add column if not exists has_explanation boolean not null default false,
  add column if not exists ocr_confidence double precision,
  add column if not exists needs_manual_review boolean not null default false;

create index if not exists knowledge_chunks_provision_idx
  on public.knowledge_chunks (provision_id)
  where provision_id is not null;

create index if not exists knowledge_chunks_doc_section_idx
  on public.knowledge_chunks (document_id, section_ref, chunk_index);

-- 4. Extend public.legal_research_runs (preserving query_kind constraint/values)
--    and public.legal_research_sources.
alter table public.legal_research_runs
  add column if not exists primary_category text,
  add column if not exists secondary_intents text[] not null default '{}',
  add column if not exists answer_type text,
  add column if not exists evidence_sufficiency text,
  add column if not exists sub_queries text[] not null default '{}';

-- Preserve all existing status values while permitting skipped_sufficient_corpus.
do $$
declare
  rec record;
begin
  for rec in
    select c.conname
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'legal_research_runs'
       and c.contype = 'c'
       and pg_get_constraintdef(c.oid) ~ '\mstatus\M'
       and pg_get_constraintdef(c.oid) !~ '\mapproval_status\M'
  loop
    execute format('alter table public.legal_research_runs drop constraint if exists %I', rec.conname);
  end loop;
end
$$;

alter table public.legal_research_runs
  add constraint legal_research_runs_status_check
  check (status in (
    'disabled',
    'not_configured',
    'search_failed',
    'no_candidates',
    'completed',
    'no_verified_sources',
    'skipped_sufficient_corpus'
  ));

alter table public.legal_research_sources
  add column if not exists source_tier text,
  add column if not exists source_quality text;

do $$
begin
  if not exists (
    select 1
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'legal_research_sources'
       and c.conname = 'legal_research_sources_source_tier_check'
  ) then
    alter table public.legal_research_sources
      add constraint legal_research_sources_source_tier_check
      check (source_tier is null or source_tier in ('curated_official', 'live_official', 'secondary_context', 'internal_guidance'));
  end if;
end
$$;
