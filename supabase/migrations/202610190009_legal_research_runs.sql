-- Ephemeral, question-specific web research is intentionally separate from
-- public.knowledge_documents. Every row is created by the service role and
-- starts unapproved; no browser role can insert, update, or approve it.

create table if not exists public.legal_research_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  query_hash text not null check (query_hash ~ '^[0-9a-f]{64}$'),
  redacted_query text not null,
  jurisdiction text not null,
  topic text not null,
  query_kind text not null check (query_kind in ('general_information', 'procedure', 'reporting', 'preservation', 'privacy', 'case_specific')),
  provider text,
  status text not null check (status in ('disabled', 'not_configured', 'search_failed', 'no_candidates', 'completed', 'no_verified_sources')),
  approval_status text not null default 'pending' check (approval_status in ('pending', 'approved', 'rejected')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.legal_research_sources (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.legal_research_runs(id) on delete cascade,
  source_key text not null,
  discovered_url text not null,
  canonical_url text,
  title text not null,
  publisher text not null,
  publication_date text,
  host text,
  verification_status text not null check (verification_status in ('candidate', 'verified', 'rejected', 'unresolved')),
  approval_status text not null default 'pending' check (approval_status in ('pending', 'approved', 'rejected')),
  http_status integer,
  content_type text,
  content_hash text,
  retrieved_at timestamptz,
  content_excerpt text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (run_id, source_key)
);

create table if not exists public.legal_research_chunks (
  chunk_id text primary key,
  source_id uuid not null references public.legal_research_sources(id) on delete cascade,
  chunk_index integer not null check (chunk_index >= 0),
  content text not null,
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (source_id, chunk_index, content_hash)
);

create index if not exists legal_research_runs_user_idx
  on public.legal_research_runs (user_id, created_at desc);
create index if not exists legal_research_runs_approval_idx
  on public.legal_research_runs (approval_status, created_at desc);
create index if not exists legal_research_sources_run_idx
  on public.legal_research_sources (run_id, verification_status, approval_status);
create index if not exists legal_research_chunks_source_idx
  on public.legal_research_chunks (source_id, chunk_index);

alter table public.legal_research_runs enable row level security;
alter table public.legal_research_sources enable row level security;
alter table public.legal_research_chunks enable row level security;

revoke all on table public.legal_research_runs from public, anon, authenticated;
revoke all on table public.legal_research_sources from public, anon, authenticated;
revoke all on table public.legal_research_chunks from public, anon, authenticated;

grant usage on schema public to service_role;
grant select, insert, update on table public.legal_research_runs to service_role;
grant select, insert, update on table public.legal_research_sources to service_role;
grant select, insert, update on table public.legal_research_chunks to service_role;
