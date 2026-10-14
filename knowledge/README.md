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
python scripts/ingest_knowledge.py --extract --index
```

`--index` requires a Supabase service-role key (or an equivalent server-side
credential) and uses `GEMINI_API_KEY` or `OPENAI_API_KEY` when embeddings are
available. Without those secrets the script still downloads, verifies,
extracts, chunks, and records the source state, but it does not pretend that
rows or embeddings were written to Supabase.

The shared index never receives user screenshots, private messages, incident
narratives, or evidence bytes.
