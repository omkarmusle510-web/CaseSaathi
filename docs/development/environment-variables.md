# Environment variables

Never copy populated secrets into committed files. `.env.example` contains
names and placeholders only.

## Browser and mobile public configuration

| Variable | Consumer | Exposure |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | Vite browser client | Public |
| `VITE_SUPABASE_ANON_KEY` | Vite browser client | Public project key |
| `SUPABASE_URL` | Flutter `--dart-define` | Public project URL |
| `SUPABASE_ANON_KEY` | Flutter `--dart-define` | Public project key |

These values do not authorize server-side administration. Never substitute a
service-role or secret key.

## Edge Function configuration

The server-side names currently represented by `.env.example` include:

- Supabase: `SUPABASE_PROJECT_REF`, `SUPABASE_SERVICE_ROLE_KEY`
- Storage and web origin: `ZENOM_WEB_ORIGIN`, `ZENOM_MAX_FILE_BYTES`,
  `ZENOM_ENABLE_EXTERNAL_STORAGE`, `ZENOM_EXTERNAL_STORAGE_PROVIDER`
- Google Drive: callback, encryption key, client IDs/secrets, and folder IDs
- Legal Navigator embeddings and answers: `ZENOM_EMBEDDING_*`,
  `NVIDIA_API_KEY`, `GEMINI_API_KEY`, `ZENOM_LLM_*`, `GROQ_API_KEY`
- Optional research: `TAVILY_API_KEY`, `ZENOM_ENABLE_WEB_RESEARCH`,
  `ZENOM_RESEARCH_SEARCH_URL`
- Trusted Circle invitations/recovery: `ZENOM_TRUSTED_CIRCLE_INVITE_URL`,
  `ZENOM_EMAIL_FROM`, `ZENOM_EMAIL_API_KEY`, `ZENOM_EMAIL_API_URL`,
  `ZENOM_ENABLE_SUPABASE_AUTH_INVITE`

Configure these with the Supabase secrets mechanism for deployed functions or
an ignored local server environment. The browser never calls Tavily, Google
Drive, NVIDIA, or Groq directly.

## Local knowledge ingestion tools

`scripts/ingest_knowledge.py` reads `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
and the embedding variables (`ZENOM_EMBEDDING_*`, `NVIDIA_API_KEY`, or
`GEMINI_API_KEY`) from the server environment or ignored local `.env` during
`--index-existing`. Optionally set `TESSERACT_CMD` if `tesseract` is installed
outside standard system paths when running PDF OCR fallback during `--extract`.
