-- Jurisdiction-aware published-corpus retrieval for Legal Navigator.
-- The older search_knowledge_chunks function remains available as a guarded
-- compatibility fallback while this migration is rolled out.

create or replace function public.search_knowledge_chunks_v2(
  p_query text,
  p_query_embedding vector(2048) default null,
  p_match_count integer default 8,
  p_jurisdiction text default null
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
  publication_date date,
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
           d.document_type, d.jurisdiction, d.version, d.publication_date
      from public.knowledge_chunks c
      join public.knowledge_documents d on d.id = c.document_id
     where d.verification_status in ('verified_official', 'verified_internal')
       and d.ingestion_status = 'indexed'
       and (p_jurisdiction is null or d.jurisdiction = p_jurisdiction)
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
         p.source_url, p.publisher, p.document_type, p.jurisdiction, p.version, p.publication_date,
         p.section_ref, p.chapter_ref, p.heading, p.page_start, p.page_end,
         p.content_hash, r.lexical_rank, r.semantic_rank, r.rrf_score
    from ranked r
    join published p on p.chunk_id = r.chunk_id
   order by r.rrf_score desc, p.chunk_id
   limit greatest(1, least(coalesce(p_match_count, 8), 20));
$$;

revoke all on function public.search_knowledge_chunks_v2(text, vector, integer, text) from public;
grant execute on function public.search_knowledge_chunks_v2(text, vector, integer, text) to authenticated;
grant execute on function public.search_knowledge_chunks_v2(text, vector, integer, text) to service_role;
