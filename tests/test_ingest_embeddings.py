from __future__ import annotations

import math
import os
import unittest
from unittest.mock import patch

from scripts import ingest_knowledge as ingest


class EmbeddingAdapterTests(unittest.TestCase):
    def config(self) -> ingest.EmbeddingConfig:
        return ingest.EmbeddingConfig(
            provider="nvidia",
            model="nvidia/nemotron-3-embed-1b",
            dimensions=2048,
            api_key="synthetic-key",
            base_url="https://integrate.api.nvidia.com/v1",
            batch_size=2,
        )

    def test_default_configuration_is_explicit_nvidia_2048(self) -> None:
        with patch.dict(os.environ, {"NVIDIA_API_KEY": "synthetic-key"}, clear=True):
            config = ingest.embedding_config()
        self.assertEqual(config.provider, "nvidia")
        self.assertEqual(config.model, "nvidia/nemotron-3-embed-1b")
        self.assertEqual(config.dimensions, 2048)

    def test_nvidia_payload_distinguishes_passage_and_query(self) -> None:
        config = self.config()
        passage = ingest.build_nvidia_embedding_payload(config, ["passage"], "passage")
        query = ingest.build_nvidia_embedding_payload(config, ["query"], "query")
        self.assertEqual(passage["input_type"], "passage")
        self.assertEqual(query["input_type"], "query")
        self.assertEqual(passage["model"], config.model)
        self.assertEqual(passage["encoding_format"], "float")

    def test_vector_validation_requires_count_dimension_and_finite_values(self) -> None:
        valid = [[1.0] * 2048]
        result = ingest.validate_embedding_vectors(valid, 1, 2048)
        self.assertEqual(len(result[0]), 2048)
        self.assertTrue(all(math.isfinite(value) for value in result[0]))
        with self.assertRaisesRegex(RuntimeError, "count"):
            ingest.validate_embedding_vectors([], 1, 2048)
        with self.assertRaisesRegex(RuntimeError, "dimension"):
            ingest.validate_embedding_vectors([[1.0]], 1, 2048)
        with self.assertRaisesRegex(RuntimeError, "non-finite"):
            ingest.validate_embedding_vectors([[float("nan")] * 2048], 1, 2048)

    def test_unknown_provider_does_not_fallback(self) -> None:
        with patch.dict(os.environ, {"ZENOM_EMBEDDING_PROVIDER": "unknown", "NVIDIA_API_KEY": "synthetic-key"}, clear=True):
            with self.assertRaisesRegex(RuntimeError, "Unsupported embedding provider"):
                ingest.embedding_config()


if __name__ == "__main__":
    unittest.main()
