"""Dependency-free lexical, fixture-vector dense, and hybrid retrieval."""

from __future__ import annotations

import math
import re
from collections import Counter, defaultdict
from typing import Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

from .models import Chunk, RetrievalResult


TOKEN_RE = re.compile(r"[\w']+", re.UNICODE)


def tokenize(text: str) -> List[str]:
    return [match.group(0).casefold() for match in TOKEN_RE.finditer(text)]


class LexicalIndex:
    """A small BM25-style in-memory index for bounded local workloads."""

    def __init__(self) -> None:
        self.chunks: Dict[str, Chunk] = {}
        self.term_frequencies: Dict[str, Counter[str]] = {}
        self.postings: Dict[str, Dict[str, int]] = defaultdict(dict)
        self.document_lengths: Dict[str, int] = {}

    def add(self, chunks: Iterable[Chunk]) -> None:
        for chunk in chunks:
            if chunk.chunk_id in self.chunks:
                continue
            terms = Counter(tokenize(chunk.text))
            self.chunks[chunk.chunk_id] = chunk
            self.term_frequencies[chunk.chunk_id] = terms
            self.document_lengths[chunk.chunk_id] = sum(terms.values())
            for term, frequency in terms.items():
                self.postings[term][chunk.chunk_id] = frequency

    def search(self, query: str, top_k: int = 5) -> List[Tuple[str, float]]:
        terms = tokenize(query)
        if not terms or not self.chunks:
            return []
        average_length = sum(self.document_lengths.values()) / len(self.chunks)
        scores: Dict[str, float] = defaultdict(float)
        k1 = 1.2
        b = 0.75
        document_count = len(self.chunks)
        for term in terms:
            posting = self.postings.get(term, {})
            if not posting:
                continue
            document_frequency = len(posting)
            idf = math.log(
                1.0 + (document_count - document_frequency + 0.5) / (document_frequency + 0.5)
            )
            for chunk_id, term_frequency in posting.items():
                length = self.document_lengths[chunk_id]
                normalization = 1.0 - b + b * (length / average_length)
                scores[chunk_id] += idf * (
                    (term_frequency * (k1 + 1.0))
                    / (term_frequency + k1 * normalization)
                )
        ranked = sorted(scores.items(), key=lambda pair: (-pair[1], pair[0]))
        return ranked[: max(0, top_k)]


def cosine_similarity(left: Sequence[float], right: Sequence[float]) -> float:
    if len(left) != len(right) or not left:
        return 0.0
    dot = sum(a * b for a, b in zip(left, right))
    left_norm = math.sqrt(sum(value * value for value in left))
    right_norm = math.sqrt(sum(value * value for value in right))
    if left_norm == 0.0 or right_norm == 0.0:
        return 0.0
    return dot / (left_norm * right_norm)


class DenseFixtureIndex:
    """Cosine search over injected vectors; not an embedding model.

    Vectors are deliberately supplied by tests or a future embedding adapter.
    This class cannot create semantic vectors from text.
    """

    def __init__(self) -> None:
        self.vectors: Dict[str, Tuple[float, ...]] = {}

    @staticmethod
    def validate_vector(vector: Sequence[float]) -> Tuple[float, ...]:
        if not isinstance(vector, (list, tuple)) or not 1 <= len(vector) <= 256:
            raise ValueError("fixture vectors must have 1 to 256 dimensions")
        if any(isinstance(value, bool) or not isinstance(value, (int, float)) for value in vector):
            raise ValueError("fixture vectors must contain only numbers")
        if any(abs(value) > 1e100 for value in vector):
            raise ValueError("fixture vector magnitudes must not exceed 1e100")
        values = tuple(float(value) for value in vector)
        if any(not math.isfinite(value) for value in values):
            raise ValueError("fixture vectors must contain only finite numbers")
        if not any(value != 0 for value in values):
            raise ValueError("fixture vectors must not be zero vectors")
        return values

    def add(self, chunk_id: str, vector: Sequence[float]) -> None:
        values = self.validate_vector(vector)
        if self.vectors and len(values) != len(next(iter(self.vectors.values()))):
            raise ValueError("all dense fixture vectors must have the same dimension")
        self.vectors[chunk_id] = values

    def search(
        self, query_vector: Optional[Sequence[float]], top_k: int = 5
    ) -> List[Tuple[str, float]]:
        if query_vector is None:
            return []
        query = self.validate_vector(query_vector)
        if not self.vectors:
            return []
        if len(query) != len(next(iter(self.vectors.values()))):
            raise ValueError("query vector dimension does not match fixture vectors")
        ranked = [
            (chunk_id, cosine_similarity(query, vector))
            for chunk_id, vector in self.vectors.items()
        ]
        ranked.sort(key=lambda pair: (-pair[1], pair[0]))
        return ranked[: max(0, top_k)]


class HybridRetriever:
    """Combine lexical and available fixture-vector scores transparently."""

    def __init__(
        self,
        lexical: Optional[LexicalIndex] = None,
        dense: Optional[DenseFixtureIndex] = None,
        lexical_weight: float = 0.6,
        dense_weight: float = 0.4,
    ) -> None:
        if lexical_weight < 0 or dense_weight < 0 or lexical_weight + dense_weight == 0:
            raise ValueError("retrieval weights must be non-negative and non-zero")
        self.lexical = lexical or LexicalIndex()
        self.dense = dense or DenseFixtureIndex()
        self.lexical_weight = lexical_weight
        self.dense_weight = dense_weight
        self.chunks: Dict[str, Chunk] = {}

    def add(self, chunks: Iterable[Chunk]) -> None:
        materialized = list(chunks)
        self.lexical.add(materialized)
        self.chunks.update({chunk.chunk_id: chunk for chunk in materialized})

    @staticmethod
    def _normalize_scores(scores: Mapping[str, float]) -> Dict[str, float]:
        if not scores:
            return {}
        minimum = min(scores.values())
        maximum = max(scores.values())
        if math.isclose(maximum, minimum):
            return {key: 1.0 for key in scores}
        return {
            key: (value - minimum) / (maximum - minimum)
            for key, value in scores.items()
        }

    def search(
        self,
        query: str,
        top_k: int = 5,
        query_vector: Optional[Sequence[float]] = None,
    ) -> Tuple[List[RetrievalResult], str]:
        lexical = self.lexical.search(query, top_k=max(top_k * 3, top_k))
        dense = self.dense.search(query_vector, top_k=max(top_k * 3, top_k))
        lexical_scores = self._normalize_scores(dict(lexical))
        dense_scores = self._normalize_scores(dict(dense))
        lexical_ranks = {chunk_id: index for index, (chunk_id, _) in enumerate(lexical, 1)}
        dense_ranks = {chunk_id: index for index, (chunk_id, _) in enumerate(dense, 1)}
        lexical_raw = dict(lexical)
        dense_raw = dict(dense)
        all_ids = set(lexical_scores) | set(dense_scores)
        has_lexical = bool(lexical_scores)
        has_dense = bool(dense_scores)
        combined: List[RetrievalResult] = []
        for chunk_id in all_ids:
            score_sum = 0.0
            weight_sum = 0.0
            if has_lexical:
                score_sum += self.lexical_weight * lexical_scores.get(chunk_id, 0.0)
                weight_sum += self.lexical_weight
            if has_dense:
                score_sum += self.dense_weight * dense_scores.get(chunk_id, 0.0)
                weight_sum += self.dense_weight
            hybrid_score = score_sum / weight_sum if weight_sum else 0.0
            combined.append(
                RetrievalResult(
                    chunk=self.chunks[chunk_id],
                    lexical_score=lexical_raw.get(chunk_id),
                    dense_score=dense_raw.get(chunk_id),
                    hybrid_score=hybrid_score,
                    lexical_rank=lexical_ranks.get(chunk_id),
                    dense_rank=dense_ranks.get(chunk_id),
                )
            )
        combined.sort(key=lambda item: (-item.hybrid_score, item.chunk.chunk_id))
        if has_dense and has_lexical:
            status = "hybrid_fixture_vectors"
        elif has_dense:
            status = "dense_fixture_vectors_only"
        elif has_lexical:
            status = "lexical_only_dense_unavailable"
        else:
            status = "no_matches"
        return combined[: max(0, top_k)], status
