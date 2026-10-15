-- Move the shared Legal Navigator vector contract to the hosted NVIDIA
-- Nemotron-3 embedding model. This migration is intentionally fail-closed:
-- existing non-null vectors must be re-embedded through an explicit parallel
-- migration plan rather than being implicitly converted or discarded.

do $$
begin
  if exists (select 1 from public.knowledge_chunks where embedding is not null) then
    raise exception using
      errcode = '55000',
      message = 'knowledge_chunks already contains embeddings; re-embed through a safe parallel migration before changing vector dimensions';
  end if;
end
$$;

drop index if exists public.knowledge_chunks_embedding_idx;
drop function if exists public.search_knowledge_chunks(text, vector, integer);

alter table public.knowledge_chunks
  alter column embedding type vector(2048)
  using embedding::vector(2048);

create index if not exists knowledge_chunks_embedding_idx
  on public.knowledge_chunks using hnsw ((embedding::halfvec(2048)) halfvec_cosine_ops);

create function public.search_knowledge_chunks(
  p_query text,
  p_query_embedding vector(2048) default null,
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
           row_number() over (order by p.embedding::halfvec(2048) <=> p_query_embedding::halfvec(2048), p.chunk_id)::integer as rank
      from published p
     where p_query_embedding is not null
       and p.embedding is not null
      order by p.embedding::halfvec(2048) <=> p_query_embedding::halfvec(2048), p.chunk_id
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
grant execute on function public.search_knowledge_chunks(text, vector, integer) to service_role;
