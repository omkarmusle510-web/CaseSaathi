"""Dependency-light lexical, dense, and reciprocal-rank-fused retrieval."""

from __future__ import annotations

import math
import re
from collections import Counter, defaultdict
from dataclasses import dataclass
from typing import Iterable

from .schemas import Chunk, RetrievedChunk


TOKEN_RE = re.compile(r"[\w§.-]+", re.UNICODE)


def tokens(text: str) -> list[str]:
    return [token.casefold() for token in TOKEN_RE.findall(text or "")]


def cosine(left: list[float], right: list[float]) -> float:
    if not left or not right or len(left) != len(right):
        return 0.0
    left_norm = math.sqrt(sum(value * value for value in left))
    right_norm = math.sqrt(sum(value * value for value in right))
    if not left_norm or not right_norm:
        return 0.0
    return sum(a * b for a, b in zip(left, right)) / (left_norm * right_norm)


@dataclass
class RetrievalResult:
    items: list[RetrievedChunk]
    dense_available: bool
    lexical_available: bool
    diagnostics: dict


class HybridRetriever:
    def __init__(self, chunks: Iterable[Chunk] = ()) -> None:
        self.chunks: list[Chunk] = list(chunks)
        self._document_frequency: Counter[str] = Counter()
        self._postings: dict[str, set[int]] = defaultdict(set)
        self._build_lexical_index()

    def replace(self, chunks: Iterable[Chunk]) -> None:
        self.chunks = list(chunks)
        self._build_lexical_index()

    def _build_lexical_index(self) -> None:
        self._document_frequency = Counter()
        self._postings = defaultdict(set)
        for index, chunk in enumerate(self.chunks):
            seen = set(tokens(chunk.text))
            for token in seen:
                self._document_frequency[token] += 1
                self._postings[token].add(index)

    def _lexical(self, query: str, filters: dict | None) -> list[tuple[int, float]]:
        query_tokens = tokens(query)
        if not query_tokens or not self.chunks:
            return []
        total = len(self.chunks)
        average_length = sum(len(tokens(chunk.text)) for chunk in self.chunks) / max(total, 1)
        query_counts = Counter(query_tokens)
        scores: list[tuple[int, float]] = []
        for index, chunk in enumerate(self.chunks):
            if not _matches_filters(chunk, filters):
                continue
            chunk_tokens = tokens(chunk.text)
            if not chunk_tokens:
                continue
            counts = Counter(chunk_tokens)
            score = 0.0
            for term, query_count in query_counts.items():
                document_frequency = self._document_frequency.get(term, 0)
                if not document_frequency:
                    continue
                idf = math.log(1 + (total - document_frequency + 0.5) / (document_frequency + 0.5))
                term_frequency = counts.get(term, 0)
                if not term_frequency:
                    continue
                k1 = 1.5
                b = 0.75
                denominator = term_frequency + k1 * (1 - b + b * len(chunk_tokens) / max(average_length, 1))
                score += idf * ((term_frequency * (k1 + 1)) / denominator) * min(query_count, 2)
            if score > 0:
                scores.append((index, score))
        return sorted(scores, key=lambda item: (-item[1], self.chunks[item[0]].chunk_id))

    def _dense(self, query_vector: list[float] | None, filters: dict | None) -> list[tuple[int, float]]:
        if not query_vector:
            return []
        ranked = []
        for index, chunk in enumerate(self.chunks):
            if chunk.vector is None or not _matches_filters(chunk, filters):
                continue
            score = cosine(query_vector, chunk.vector)
            if score > 0:
                ranked.append((index, score))
        return sorted(ranked, key=lambda item: (-item[1], self.chunks[item[0]].chunk_id))

    def search(
        self,
        query: str,
        *,
        top_k: int = 5,
        query_vector: list[float] | None = None,
        filters: dict | None = None,
    ) -> RetrievalResult:
        top_k = max(1, min(int(top_k), 20))
        lexical = self._lexical(query, filters)[: max(top_k * 3, top_k)]
        dense = self._dense(query_vector, filters)[: max(top_k * 3, top_k)]
        lexical_ranks = {index: rank for rank, (index, _) in enumerate(lexical, start=1)}
        dense_ranks = {index: rank for rank, (index, _) in enumerate(dense, start=1)}
        lexical_scores = dict(lexical)
        dense_scores = dict(dense)
        candidates = set(lexical_ranks) | set(dense_ranks)
        fused: list[RetrievedChunk] = []
        for index in candidates:
            rank_score = 0.0
            if index in lexical_ranks:
                rank_score += 1 / (60 + lexical_ranks[index])
            if index in dense_ranks:
                rank_score += 1 / (60 + dense_ranks[index])
            fused.append(RetrievedChunk(
                chunk=self.chunks[index],
                lexical_score=lexical_scores.get(index),
                dense_score=dense_scores.get(index),
                hybrid_score=rank_score,
                lexical_rank=lexical_ranks.get(index),
                dense_rank=dense_ranks.get(index),
            ))
        fused.sort(key=lambda item: (-item.hybrid_score, item.chunk.chunk_id))
        return RetrievalResult(
            items=fused[:top_k],
            dense_available=bool(dense),
            lexical_available=bool(lexical),
            diagnostics={
                "fusion": "reciprocal_rank_fusion",
                "rrf_k": 60,
                "lexical_candidates": len(lexical),
                "dense_candidates": len(dense),
                "filters": filters or {},
            },
        )


def _matches_filters(chunk: Chunk, filters: dict | None) -> bool:
    if not filters:
        return True
    if filters.get("jurisdiction") and chunk.jurisdiction != filters["jurisdiction"]:
        return False
    if filters.get("source_id") and chunk.source_id != filters["source_id"]:
        return False
    if filters.get("source_version") and chunk.source_version != filters["source_version"]:
        return False
    return True
