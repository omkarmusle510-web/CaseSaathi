"""Administrator-approved legal source loading and structure-aware chunking."""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any

from .normalize import normalize_text
from .retrieval import HybridRetriever
from .schemas import Chunk


class KnowledgeBase:
    def __init__(self, sources: list[dict[str, Any]] | None = None) -> None:
        self.sources: dict[str, dict[str, Any]] = {}
        self.chunks: list[Chunk] = []
        self.retriever = HybridRetriever()
        for source in sources or []:
            self.add_source(source)

    @classmethod
    def from_path(cls, path: Path) -> "KnowledgeBase":
        if not path.exists():
            return cls()
        with path.open("r", encoding="utf-8") as handle:
            payload = json.load(handle)
        if not isinstance(payload, list):
            raise ValueError("The legal corpus must be a JSON array of administrator-approved sources.")
        return cls(payload)

    def add_source(self, source: dict[str, Any]) -> None:
        required = ("source_id", "canonical_url", "institution", "title", "text")
        missing = [field for field in required if not source.get(field)]
        if missing:
            raise ValueError(f"Legal source is missing required fields: {', '.join(missing)}")
        if not str(source["canonical_url"]).startswith("https://"):
            raise ValueError("Legal source canonical_url must use HTTPS.")
        if source.get("approved") is not True:
            raise ValueError("Only administrator-approved sources may enter the legal knowledge base.")
        source_id = str(source["source_id"])
        text = normalize_text(str(source["text"]))
        if not text:
            raise ValueError("Legal source text cannot be empty.")
        content_hash = hashlib.sha256(text.encode("utf-8")).hexdigest()
        stored = dict(source)
        stored["text"] = text
        stored["content_hash"] = content_hash
        stored["processing_status"] = "ready"
        self.sources[source_id] = stored
        self._rebuild_chunks()

    def _rebuild_chunks(self) -> None:
        chunks: list[Chunk] = []
        for source_id, source in sorted(self.sources.items()):
            text = source["text"]
            for number, (start, end, part) in enumerate(_structure_aware_chunks(text), start=1):
                digest = hashlib.sha256(f"{source_id}:{number}:{part}".encode("utf-8")).hexdigest()[:16]
                chunks.append(Chunk(
                    chunk_id=f"{source_id}:chunk:{number}",
                    source_id=source_id,
                    text=part,
                    source_title=str(source["title"]),
                    canonical_url=str(source["canonical_url"]),
                    institution=str(source["institution"]),
                    section=source.get("section"),
                    jurisdiction=source.get("jurisdiction"),
                    source_version=source.get("version") or source.get("effective_date"),
                    source_hash=source["content_hash"],
                    char_start=start,
                    char_end=end,
                    approved=True,
                    vector=source.get("vectors", {}).get(str(number)) if isinstance(source.get("vectors"), dict) else None,
                ))
        self.chunks = chunks
        self.retriever.replace(chunks)


def _structure_aware_chunks(text: str, max_chars: int = 1400) -> list[tuple[int, int, str]]:
    """Keep headings, provisos, and nearby paragraphs together where possible."""

    paragraphs = [(match.start(), match.end(), match.group().strip()) for match in re.finditer(r"\S(?:.*?\S)?(?=\n\s*\n|$)", text, re.DOTALL)]
    if not paragraphs:
        return [(0, len(text), text)]
    result: list[tuple[int, int, str]] = []
    start = paragraphs[0][0]
    end = paragraphs[0][1]
    parts = [paragraphs[0][2]]
    for paragraph_start, paragraph_end, paragraph in paragraphs[1:]:
        candidate = "\n\n".join(parts + [paragraph])
        is_qualifier = bool(re.match(r"(?i)\s*(provided that|provided further|provided|exception|explanation|note|but)", paragraph))
        if len(candidate) <= max_chars or is_qualifier:
            parts.append(paragraph)
            end = paragraph_end
        else:
            result.append((start, end, "\n\n".join(parts)))
            start, end, parts = paragraph_start, paragraph_end, [paragraph]
    result.append((start, end, "\n\n".join(parts)))
    return result
