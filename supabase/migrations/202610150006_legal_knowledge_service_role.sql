-- The shared knowledge tables are not browser-readable. Grant only the
-- server-side ingestion role the privileges required for idempotent upserts
-- and operational verification; authenticated users continue through the
-- published search RPC exposed by the Legal Navigator function.

grant usage on schema public to service_role;
grant select, insert, update on table public.knowledge_documents to service_role;
grant select, insert, update on table public.knowledge_chunks to service_role;
grant execute on function public.search_knowledge_chunks(text, vector, integer) to service_role;
