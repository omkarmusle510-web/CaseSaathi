-- CaseSaathi SafePath Phase 1 + Phase 2: Additive retrieval and provision RPCs.
--
-- Keeps public.search_knowledge_chunks and public.search_knowledge_chunks_v2
-- completely untouched for backward compatibility.

-- 1. Metadata-, jurisdiction-, internal-guidance-, and date-aware hybrid RRF
--    retrieval over verified active knowledge chunks (up to 50 candidates).
create or replace function public.search_knowledge_chunks_v3(
  p_query text,
  p_query_embedding vector(2048) default null,
  p_match_count integer default 36,
  p_jurisdiction text default null,
  p_as_of_date date default null,
  p_include_internal boolean default true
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
  rrf_score double precision,
  source_tier text,
  commencement_status text,
  effective_from date,
  effective_to date,
  audience_scope text,
  provision_id uuid,
  subsection_ref text,
  has_proviso boolean,
  has_explanation boolean,
  document_metadata jsonb
)
language sql
stable
security definer
set search_path = public
as $$
  with query_parsed as (
    select
      nullif(trim(coalesce(p_query, '')), '') as raw_query,
      plainto_tsquery('simple', coalesce(p_query, '')) as and_tsq,
      coalesce(
        (
          select nullif(
            string_agg(nullif(plainto_tsquery('simple', filtered.lex)::text, ''), ' | '),
            ''
          )::tsquery
          from (
            select distinct t.lex
              from unnest(tsvector_to_array(to_tsvector('simple', coalesce(p_query, '')))) as t(lex)
             where t.lex <> all (array[
               'a','an','and','are','as','at','be','by','can','could','did','do','does',
               'for','from','had','has','have','he','her','here','hers','him','his','how',
               'i','if','in','into','is','it','its','may','me','might','my','of','on','or',
               'our','ours','shall','she','should','so','some','someone','that','the','their',
               'theirs','them','then','there','these','they','this','those','to','under','us',
               'was','we','were','what','when','where','which','who','whom','whose','why',
               'will','with','would','you','your','yours'
             ])
             order by t.lex
             limit 32
          ) as filtered
        ),
        plainto_tsquery('simple', coalesce(p_query, ''))
      ) as or_tsq
  ),
  published as (
    select
      c.chunk_id,
      c.document_id,
      c.content,
      c.content_hash,
      c.search_vector,
      c.embedding,
      c.section_ref,
      c.subsection_ref,
      c.chapter_ref,
      c.heading,
      c.page_start,
      c.page_end,
      c.provision_id,
      c.has_proviso,
      c.has_explanation,
      d.title,
      d.short_title,
      d.source_url,
      d.publisher,
      d.document_type,
      d.jurisdiction,
      d.version,
      d.publication_date,
      d.source_tier,
      case
        when lp.id is not null and lp.commencement_status <> 'unknown' then lp.commencement_status
        else d.commencement_status
      end as effective_commencement_status,
      coalesce(lp.effective_from, d.effective_from) as effective_from_date,
      coalesce(lp.effective_to, d.effective_to) as effective_to_date,
      d.audience_scope,
      d.metadata as document_metadata,
      lp.search_vector as provision_search_vector
    from public.knowledge_chunks c
    join public.knowledge_documents d on d.id = c.document_id
    left join public.legal_provisions lp on lp.id = c.provision_id
   where d.verification_status in ('verified_official', 'verified_internal')
     and d.ingestion_status = 'indexed'
     and d.is_active = true
     and d.review_status not in ('needs_manual_review', 'deprecated')
     and d.ocr_status <> 'ocr_failed'
     and coalesce(c.needs_manual_review, false) = false
     and (
       p_include_internal
       or (d.source_tier <> 'internal_guidance' and d.verification_status <> 'verified_internal')
     )
     and (
       nullif(trim(coalesce(p_jurisdiction, '')), '') is null
       or (
         lower(trim(p_jurisdiction)) in ('maharashtra', 'maharashtra (india)')
         and lower(d.jurisdiction) in ('maharashtra', 'india')
       )
       or lower(d.jurisdiction) = lower(trim(p_jurisdiction))
     )
  ),
  lexical as (
    select
      p.chunk_id,
      row_number() over (
        order by
          (
            (case when qp.and_tsq is not null and numnode(qp.and_tsq) > 0 and p.search_vector @@ qp.and_tsq then 1.0 else 0.0 end)
            + ts_rank_cd(p.search_vector, qp.or_tsq)
            + (case when p.provision_search_vector is not null and p.provision_search_vector @@ qp.or_tsq then 0.5 * ts_rank_cd(p.provision_search_vector, qp.or_tsq) else 0.0 end)
          ) desc,
          p.chunk_id
      )::integer as rank
    from published p
    cross join query_parsed qp
   where qp.raw_query is not null
     and qp.or_tsq is not null
     and numnode(qp.or_tsq) > 0
     and (
       p.search_vector @@ qp.or_tsq
       or (p.provision_search_vector is not null and p.provision_search_vector @@ qp.or_tsq)
     )
   order by
     (
       (case when qp.and_tsq is not null and numnode(qp.and_tsq) > 0 and p.search_vector @@ qp.and_tsq then 1.0 else 0.0 end)
       + ts_rank_cd(p.search_vector, qp.or_tsq)
       + (case when p.provision_search_vector is not null and p.provision_search_vector @@ qp.or_tsq then 0.5 * ts_rank_cd(p.provision_search_vector, qp.or_tsq) else 0.0 end)
     ) desc,
     p.chunk_id
   limit 80
  ),
  semantic as (
    select
      p.chunk_id,
      row_number() over (
        order by p.embedding::halfvec(2048) <=> p_query_embedding::halfvec(2048), p.chunk_id
      )::integer as rank
    from published p
   where p_query_embedding is not null
     and p.embedding is not null
   order by p.embedding::halfvec(2048) <=> p_query_embedding::halfvec(2048), p.chunk_id
   limit 80
  ),
  candidate_ids as (
    select chunk_id from lexical
    union
    select chunk_id from semantic
  ),
  ranked as (
    select
      ids.chunk_id,
      l.rank as lexical_rank,
      s.rank as semantic_rank,
      (
        (coalesce(1.0 / (60 + l.rank), 0.0) + coalesce(1.0 / (60 + s.rank), 0.0))
        * case
            when p_as_of_date is null then 1.0
            when (p.effective_to_date is not null and p.effective_to_date < p_as_of_date)
              or p.effective_commencement_status in ('superseded', 'repealed') then 0.85
            when (p.effective_from_date is not null and p.effective_from_date > p_as_of_date)
              or (p.effective_from_date is null and p.effective_commencement_status = 'future_commencement') then 0.95
            when p.effective_commencement_status in ('in_force', 'partially_commenced', 'guidance_active')
              or (p.effective_from_date is not null and p.effective_from_date <= p_as_of_date) then 1.05
            else 1.0
          end
      )::double precision as rrf_score
    from candidate_ids ids
    join published p on p.chunk_id = ids.chunk_id
    left join lexical l on l.chunk_id = ids.chunk_id
    left join semantic s on s.chunk_id = ids.chunk_id
  )
  select
    p.chunk_id,
    p.document_id,
    p.content,
    p.title,
    p.short_title,
    p.source_url,
    p.publisher,
    p.document_type,
    p.jurisdiction,
    p.version,
    p.publication_date,
    p.section_ref,
    p.chapter_ref,
    p.heading,
    p.page_start,
    p.page_end,
    p.content_hash,
    r.lexical_rank,
    r.semantic_rank,
    r.rrf_score,
    p.source_tier,
    p.effective_commencement_status as commencement_status,
    p.effective_from_date as effective_from,
    p.effective_to_date as effective_to,
    p.audience_scope,
    p.provision_id,
    p.subsection_ref,
    p.has_proviso,
    p.has_explanation,
    p.document_metadata
  from ranked r
  join published p on p.chunk_id = r.chunk_id
 order by r.rrf_score desc, p.chunk_id
 limit greatest(1, least(coalesce(p_match_count, 36), 50));
$$;

revoke all on function public.search_knowledge_chunks_v3(text, vector, integer, text, date, boolean) from public, anon;
grant execute on function public.search_knowledge_chunks_v3(text, vector, integer, text, date, boolean) to authenticated, service_role;

-- 2. Exact act/provision + FTS + date-aware validity lookup across public.legal_provisions.
create or replace function public.search_legal_provisions(
  p_query text default null,
  p_act_key text default null,
  p_provision_number text default null,
  p_jurisdiction text default null,
  p_as_of_date date default null,
  p_match_count integer default 12
) returns table (
  id uuid,
  document_id uuid,
  act_key text,
  document_title text,
  short_title text,
  publisher text,
  authority_name text,
  source_tier text,
  provision_type text,
  provision_number text,
  subsection_number text,
  clause_number text,
  parent_provision_id uuid,
  chapter_number text,
  heading text,
  provision_text text,
  proviso_text text,
  explanation_text text,
  illustration_text text,
  amendment_notes text,
  jurisdiction text,
  source_url text,
  page_start integer,
  page_end integer,
  publication_date date,
  effective_from date,
  effective_to date,
  commencement_status text,
  commencement_notification text,
  validity_status text,
  as_of_date date,
  version text,
  content_hash text,
  metadata jsonb,
  exact_match boolean,
  match_score double precision
)
language sql
stable
security definer
set search_path = public
as $$
  with params as (
    select
      nullif(trim(coalesce(p_query, '')), '') as raw_query,
      nullif(lower(trim(coalesce(p_act_key, ''))), '') as act_filter,
      nullif(
        regexp_replace(
          lower(trim(coalesce(p_provision_number, ''))),
          '^(?:section|sec[.]?|s[.]|rule|art[.]?|article)\s+',
          ''
        ),
        ''
      ) as prov_filter,
      coalesce(p_as_of_date, current_date) as target_date,
      plainto_tsquery('simple', coalesce(p_query, '')) as and_tsq,
      coalesce(
        (
          select nullif(
            string_agg(nullif(plainto_tsquery('simple', filtered.lex)::text, ''), ' | '),
            ''
          )::tsquery
          from (
            select distinct t.lex
              from unnest(tsvector_to_array(to_tsvector('simple', coalesce(p_query, '')))) as t(lex)
             where t.lex <> all (array[
               'a','an','and','are','as','at','be','by','can','could','did','do','does',
               'for','from','had','has','have','he','her','here','hers','him','his','how',
               'i','if','in','into','is','it','its','may','me','might','my','of','on','or',
               'our','ours','shall','she','should','so','some','someone','that','the','their',
               'theirs','them','then','there','these','they','this','those','to','under','us',
               'was','we','were','what','when','where','which','who','whom','whose','why',
               'will','with','would','you','your','yours'
             ])
             order by t.lex
             limit 32
          ) as filtered
        ),
        plainto_tsquery('simple', coalesce(p_query, ''))
      ) as or_tsq
  ),
  matched as (
    select
      lp.id,
      lp.document_id,
      lp.act_key,
      d.title as document_title,
      d.short_title,
      d.publisher,
      d.authority_name,
      d.source_tier,
      lp.provision_type,
      lp.provision_number,
      lp.subsection_number,
      lp.clause_number,
      lp.parent_provision_id,
      lp.chapter_number,
      lp.heading,
      lp.provision_text,
      lp.proviso_text,
      lp.explanation_text,
      lp.illustration_text,
      lp.amendment_notes,
      lp.jurisdiction,
      lp.source_url,
      lp.page_start,
      lp.page_end,
      coalesce(lp.publication_date, d.publication_date) as publication_date,
      lp.effective_from,
      lp.effective_to,
      lp.commencement_status,
      lp.commencement_notification,
      case
        when lp.effective_to is not null and lp.effective_to < prm.target_date then
          case when lp.commencement_status = 'repealed' then 'repealed' else 'superseded_or_expired' end
        when lp.effective_from is not null and lp.effective_from > prm.target_date then 'not_yet_commenced'
        when lp.effective_to is not null and lp.effective_to >= prm.target_date
          and (lp.effective_from is null or lp.effective_from <= prm.target_date) then
          case when lp.commencement_status = 'partially_commenced' then 'partially_commenced' else 'in_force' end
        when lp.effective_from is not null and lp.effective_from <= prm.target_date
          and lp.commencement_status = 'future_commencement' then 'in_force'
        when lp.commencement_status = 'repealed' then 'repealed'
        when lp.commencement_status = 'superseded' then 'superseded'
        when lp.commencement_status = 'future_commencement' then 'not_yet_commenced'
        when lp.commencement_status = 'partially_commenced' then 'partially_commenced'
        when lp.commencement_status = 'guidance_active' then 'guidance_active'
        when lp.commencement_status = 'in_force' then 'in_force'
        when lp.effective_from is not null and lp.effective_from <= prm.target_date then 'in_force'
        else 'unknown'
      end as validity_status,
      prm.target_date as as_of_date,
      lp.version,
      lp.content_hash,
      lp.metadata,
      (
        (prm.act_filter is not null and (lower(lp.act_key) = prm.act_filter or lower(d.canonical_key) = prm.act_filter))
        or (
          prm.prov_filter is not null
          and (
            lower(lp.provision_number) = prm.prov_filter
            or lower(lp.provision_number || coalesce('(' || lp.subsection_number || ')', '')) = prm.prov_filter
          )
        )
      ) as exact_match,
      (
        (case when prm.act_filter is not null and (lower(lp.act_key) = prm.act_filter or lower(d.canonical_key) = prm.act_filter) then 2.0 else 0.0 end)
        + (case
             when prm.prov_filter is not null and lower(lp.provision_number) = prm.prov_filter then 3.0
             when prm.prov_filter is not null and lower(lp.provision_number || coalesce('(' || lp.subsection_number || ')', '')) = prm.prov_filter then 3.5
             else 0.0
           end)
        + (case when prm.and_tsq is not null and numnode(prm.and_tsq) > 0 and lp.search_vector @@ prm.and_tsq then 1.0 else 0.0 end)
        + (case when prm.or_tsq is not null and numnode(prm.or_tsq) > 0 and lp.search_vector @@ prm.or_tsq then ts_rank_cd(lp.search_vector, prm.or_tsq) else 0.0 end)
        + (case when lp.parent_provision_id is null then 0.1 else 0.0 end)
      )::double precision as match_score
    from public.legal_provisions lp
    join public.knowledge_documents d on d.id = lp.document_id
    cross join params prm
   where d.verification_status in ('verified_official', 'verified_internal')
     and d.ingestion_status = 'indexed'
     and d.is_active = true
     and d.review_status not in ('needs_manual_review', 'deprecated')
     and d.ocr_status <> 'ocr_failed'
     and (
       nullif(trim(coalesce(p_jurisdiction, '')), '') is null
       or (
         lower(trim(p_jurisdiction)) in ('maharashtra', 'maharashtra (india)')
         and lower(lp.jurisdiction) in ('maharashtra', 'india')
       )
       or lower(lp.jurisdiction) = lower(trim(p_jurisdiction))
     )
     and (
       prm.act_filter is null
       or lower(lp.act_key) = prm.act_filter
       or lower(d.canonical_key) = prm.act_filter
     )
     and (
       prm.prov_filter is null
       or lower(lp.provision_number) = prm.prov_filter
       or lower(lp.provision_number || coalesce('(' || lp.subsection_number || ')', '')) = prm.prov_filter
     )
     and (
       prm.raw_query is not null
       or prm.act_filter is not null
       or prm.prov_filter is not null
     )
     and (
       (prm.act_filter is not null and prm.prov_filter is not null)
       or prm.raw_query is null
       or (prm.or_tsq is not null and numnode(prm.or_tsq) > 0 and lp.search_vector @@ prm.or_tsq)
     )
  )
  select
    m.id,
    m.document_id,
    m.act_key,
    m.document_title,
    m.short_title,
    m.publisher,
    m.authority_name,
    m.source_tier,
    m.provision_type,
    m.provision_number,
    m.subsection_number,
    m.clause_number,
    m.parent_provision_id,
    m.chapter_number,
    m.heading,
    m.provision_text,
    m.proviso_text,
    m.explanation_text,
    m.illustration_text,
    m.amendment_notes,
    m.jurisdiction,
    m.source_url,
    m.page_start,
    m.page_end,
    m.publication_date,
    m.effective_from,
    m.effective_to,
    m.commencement_status,
    m.commencement_notification,
    m.validity_status,
    m.as_of_date,
    m.version,
    m.content_hash,
    m.metadata,
    m.exact_match,
    m.match_score
  from matched m
 order by m.match_score desc, m.act_key, m.provision_number, coalesce(m.subsection_number, ''), m.id
 limit greatest(1, least(coalesce(p_match_count, 12), 50));
$$;

revoke all on function public.search_legal_provisions(text, text, text, text, date, integer) from public, anon;
grant execute on function public.search_legal_provisions(text, text, text, text, date, integer) to authenticated, service_role;

-- 3. Parent-section & sibling-chunk context expansion (keeping provisos,
--    explanations, subsections, and adjacent chunks attached).
create or replace function public.expand_knowledge_chunk_context(
  p_chunk_ids text[],
  p_window integer default 1
) returns table (
  chunk_id text,
  seed_chunk_id text,
  is_seed boolean,
  document_id uuid,
  chunk_index integer,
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
  subsection_ref text,
  clause_ref text,
  chapter_ref text,
  heading text,
  page_start integer,
  page_end integer,
  content_hash text,
  has_proviso boolean,
  has_explanation boolean,
  source_tier text,
  commencement_status text,
  effective_from date,
  effective_to date,
  audience_scope text,
  provision_id uuid,
  act_key text,
  provision_type text,
  provision_number text,
  subsection_number text,
  clause_number text,
  provision_heading text,
  provision_text text,
  proviso_text text,
  explanation_text text,
  illustration_text text,
  amendment_notes text,
  commencement_notification text,
  parent_provision_id uuid,
  parent_provision_number text,
  parent_heading text,
  parent_provision_text text,
  parent_proviso_text text,
  parent_explanation_text text
)
language sql
stable
security definer
set search_path = public
as $$
  with seeds as (
    select
      s.chunk_id,
      s.document_id,
      s.chunk_index,
      s.section_ref
    from public.knowledge_chunks s
    join public.knowledge_documents d on d.id = s.document_id
   where p_chunk_ids is not null
     and s.chunk_id = any (p_chunk_ids)
     and d.verification_status in ('verified_official', 'verified_internal')
     and d.ingestion_status = 'indexed'
     and d.is_active = true
     and d.review_status not in ('needs_manual_review', 'deprecated')
     and d.ocr_status <> 'ocr_failed'
     and coalesce(s.needs_manual_review, false) = false
  ),
  deduped as (
    select distinct on (c.chunk_id)
      c.chunk_id,
      s.chunk_id as seed_chunk_id,
      (c.chunk_id = s.chunk_id) as is_seed,
      c.document_id,
      c.chunk_index,
      c.content,
      d.title,
      d.short_title,
      d.source_url,
      d.publisher,
      d.document_type,
      d.jurisdiction,
      d.version,
      d.publication_date,
      c.section_ref,
      c.subsection_ref,
      c.clause_ref,
      c.chapter_ref,
      c.heading,
      c.page_start,
      c.page_end,
      c.content_hash,
      c.has_proviso,
      c.has_explanation,
      d.source_tier,
      case
        when lp.id is not null and lp.commencement_status <> 'unknown' then lp.commencement_status
        else d.commencement_status
      end as commencement_status,
      coalesce(lp.effective_from, d.effective_from) as effective_from,
      coalesce(lp.effective_to, d.effective_to) as effective_to,
      d.audience_scope,
      c.provision_id,
      lp.act_key,
      lp.provision_type,
      lp.provision_number,
      lp.subsection_number,
      lp.clause_number,
      lp.heading as provision_heading,
      lp.provision_text,
      lp.proviso_text,
      lp.explanation_text,
      lp.illustration_text,
      lp.amendment_notes,
      lp.commencement_notification,
      lp.parent_provision_id,
      parent_lp.provision_number as parent_provision_number,
      parent_lp.heading as parent_heading,
      parent_lp.provision_text as parent_provision_text,
      parent_lp.proviso_text as parent_proviso_text,
      parent_lp.explanation_text as parent_explanation_text
    from seeds s
    join public.knowledge_chunks c
      on c.document_id = s.document_id
     and coalesce(c.needs_manual_review, false) = false
     and (
       c.chunk_id = s.chunk_id
       or (s.section_ref is not null and c.section_ref = s.section_ref)
       or c.chunk_index between s.chunk_index - greatest(0, least(coalesce(p_window, 1), 5))
                              and s.chunk_index + greatest(0, least(coalesce(p_window, 1), 5))
     )
    join public.knowledge_documents d on d.id = c.document_id
    left join public.legal_provisions lp on lp.id = c.provision_id
    left join public.legal_provisions parent_lp on parent_lp.id = lp.parent_provision_id
   order by
     c.chunk_id,
     (c.chunk_id = s.chunk_id) desc,
     abs(c.chunk_index - s.chunk_index) asc,
     s.chunk_index asc
  )
  select
    chunk_id,
    seed_chunk_id,
    is_seed,
    document_id,
    chunk_index,
    content,
    title,
    short_title,
    source_url,
    publisher,
    document_type,
    jurisdiction,
    version,
    publication_date,
    section_ref,
    subsection_ref,
    clause_ref,
    chapter_ref,
    heading,
    page_start,
    page_end,
    content_hash,
    has_proviso,
    has_explanation,
    source_tier,
    commencement_status,
    effective_from,
    effective_to,
    audience_scope,
    provision_id,
    act_key,
    provision_type,
    provision_number,
    subsection_number,
    clause_number,
    provision_heading,
    provision_text,
    proviso_text,
    explanation_text,
    illustration_text,
    amendment_notes,
    commencement_notification,
    parent_provision_id,
    parent_provision_number,
    parent_heading,
    parent_provision_text,
    parent_proviso_text,
    parent_explanation_text
  from deduped
 order by document_id, chunk_index, chunk_id
 limit 200;
$$;

revoke all on function public.expand_knowledge_chunk_context(text[], integer) from public, anon;
grant execute on function public.expand_knowledge_chunk_context(text[], integer) to authenticated, service_role;
