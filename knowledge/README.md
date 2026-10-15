# Zenom trusted knowledge

This directory is the local working area for the shared Zenom Legal Navigator
knowledge base.

- `raw/` contains downloaded source files and is intentionally ignored by Git.
- `extracted/` contains normalized extraction reports and is intentionally
  ignored by Git.
- `guidance/` contains Zenom-authored guidance. These documents are labelled
  as internal guidance, never as government legislation.
- `manifest.json` is written by `scripts/ingest_knowledge.py` and records the
  source URL, checksum, extraction status, verification result, and counts.

Run the reproducible pipeline from the repository root:

```text
python scripts/ingest_knowledge.py --extract
python scripts/ingest_knowledge.py --index-existing
```

`--index-existing` requires a Supabase service-role key (or an equivalent
server-side credential) and uses the explicit embedding configuration in
`.env`. The default is NVIDIA NIM with
`nvidia/nemotron-3-embed-1b` and `vector(2048)` embeddings. A Gemini adapter is
available only when `ZENOM_EMBEDDING_PROVIDER=gemini` is explicitly selected
and its output passes the same 2048-dimensional validation. There is no silent
fallback between providers.

The resumable indexer reads verified extraction artifacts, skips inaccessible
sources, reuses chunks already stored with the same embedding model and
dimension, validates every vector before any database write, and upserts the
shared index idempotently.

The shared index never receives user screenshots, private messages, incident
narratives, or evidence bytes.
