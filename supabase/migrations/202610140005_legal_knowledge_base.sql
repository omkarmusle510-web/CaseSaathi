-- Shared, trusted knowledge for Zenom's Legal Navigator.
-- User evidence is intentionally not stored in these tables. Private case
-- records remain in the existing evidence/case tables and functions.

create extension if not exists vector;

create table if not exists public.knowledge_documents (
  id uuid primary key default gen_random_uuid(),
  canonical_key text not null unique,
  title text not null,
  short_title text,
  source_url text not null,
  publisher text not null,
  document_type text not null check (document_type in ('legislation', 'rule', 'corrigendum', 'reporting_guidance', 'emergency_guidance', 'faq', 'zenom_guidance')),
  jurisdiction text not null default 'India',
  version text,
  publication_date date,
  retrieval_date date not null default current_date,
  file_checksum text,
  source_checksum text not null,
  verification_status text not null check (verification_status in ('verified_official', 'verified_internal', 'needs_review', 'blocked')),
  ingestion_status text not null default 'pending' check (ingestion_status in ('pending', 'extracted', 'indexed', 'failed')),
  extraction_status text,
  page_count integer,
  extracted_text text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.knowledge_chunks (
  chunk_id text primary key,
  document_id uuid not null references public.knowledge_documents(id) on delete cascade,
  chunk_index integer not null,
  content text not null,
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  token_count integer not null check (token_count >= 0),
  section_ref text,
  chapter_ref text,
  heading text,
  page_start integer,
  page_end integer,
  source_url text not null,
  document_version text,
  chunking_version text not null,
  embedding vector(1536),
  embedding_model text,
  search_vector tsvector generated always as (to_tsvector('simple', coalesce(content, ''))) stored,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (document_id, chunk_index, content_hash)
);

create index if not exists knowledge_documents_status_idx
  on public.knowledge_documents (verification_status, ingestion_status);
create index if not exists knowledge_documents_type_idx
  on public.knowledge_documents (document_type, publication_date desc);
create index if not exists knowledge_chunks_document_idx
  on public.knowledge_chunks (document_id, chunk_index);
create index if not exists knowledge_chunks_search_idx
  on public.knowledge_chunks using gin (search_vector);
create index if not exists knowledge_chunks_embedding_idx
  on public.knowledge_chunks using ivfflat (embedding vector_cosine_ops) with (lists = 100);

alter table public.knowledge_documents enable row level security;
alter table public.knowledge_chunks enable row level security;

-- Direct table reads are deliberately not granted to browser roles. The
-- Legal Navigator function exposes only published chunks and citation fields.
revoke all on table public.knowledge_documents from anon, authenticated;
revoke all on table public.knowledge_chunks from anon, authenticated;

create or replace function public.search_knowledge_chunks(
  p_query text,
  p_query_embedding vector(1536) default null,
  p_match_count integer default 8
) returns table (
  chunk_id text,
  document_id uuid,
  content text,
  title text,
  short_title text,
  source_url text,
  publisher text,
  document_type text,
  jurisdiction text,
  version text,
  section_ref text,
  chapter_ref text,
  heading text,
  page_start integer,
  page_end integer,
  content_hash text,
  lexical_rank integer,
  semantic_rank integer,
  rrf_score double precision
)
language sql
stable
security definer
set search_path = public
as $$
  with published as (
    select c.chunk_id, c.document_id, c.content, c.content_hash,
           c.search_vector, c.embedding, c.section_ref, c.chapter_ref,
           c.heading, c.page_start, c.page_end,
           d.title, d.short_title, d.source_url, d.publisher,
           d.document_type, d.jurisdiction, d.version
      from public.knowledge_chunks c
      join public.knowledge_documents d on d.id = c.document_id
     where d.verification_status in ('verified_official', 'verified_internal')
       and d.ingestion_status = 'indexed'
  ),
  lexical as (
    select p.chunk_id,
           row_number() over (
             order by ts_rank_cd(p.search_vector, plainto_tsquery('simple', p_query)) desc,
                      p.chunk_id
           )::integer as rank
      from published p
     where p.search_vector @@ plainto_tsquery('simple', p_query)
     order by ts_rank_cd(p.search_vector, plainto_tsquery('simple', p_query)) desc, p.chunk_id
     limit 50
  ),
  semantic as (
    select p.chunk_id,
           row_number() over (order by p.embedding <=> p_query_embedding, p.chunk_id)::integer as rank
      from published p
     where p_query_embedding is not null
       and p.embedding is not null
     order by p.embedding <=> p_query_embedding, p.chunk_id
     limit 50
  ),
  candidate_ids as (
    select chunk_id from lexical
    union
    select chunk_id from semantic
  ),
  ranked as (
    select ids.chunk_id,
           l.rank as lexical_rank,
           s.rank as semantic_rank,
           (coalesce(1.0 / (60 + l.rank), 0.0) + coalesce(1.0 / (60 + s.rank), 0.0))::double precision as rrf_score
      from candidate_ids ids
      left join lexical l on l.chunk_id = ids.chunk_id
      left join semantic s on s.chunk_id = ids.chunk_id
  )
  select p.chunk_id, p.document_id, p.content, p.title, p.short_title,
         p.source_url, p.publisher, p.document_type, p.jurisdiction, p.version,
         p.section_ref, p.chapter_ref, p.heading, p.page_start, p.page_end,
         p.content_hash, r.lexical_rank, r.semantic_rank, r.rrf_score
    from ranked r
    join published p on p.chunk_id = r.chunk_id
   order by r.rrf_score desc, p.chunk_id
   limit greatest(1, least(coalesce(p_match_count, 8), 20));
$$;

revoke all on function public.search_knowledge_chunks(text, vector, integer) from public;
grant execute on function public.search_knowledge_chunks(text, vector, integer) to authenticated;
