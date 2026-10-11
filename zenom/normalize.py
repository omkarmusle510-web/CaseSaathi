"""Deterministic text normalization with explicit unsupported-modality states."""

from __future__ import annotations

import base64
import binascii
import hashlib
import re
import unicodedata
from typing import Any, Dict, List, Mapping, Optional, Tuple

from .models import Chunk, NormalizedSource
from .privacy import PrivacyError, PrivacyPolicy, content_hash


SUPPORTED_MODALITIES = {"text", "image", "audio", "document", "pdf"}
MAX_CHUNK_CHARS = 900
CHUNK_OVERLAP_CHARS = 120
_WHITESPACE_RE = re.compile(r"[ \t]+")


def canonicalize_text(text: str) -> str:
    """Make text stable while preserving meaningful line and character order."""

    normalized = unicodedata.normalize("NFKC", text)
    normalized = normalized.replace("\r\n", "\n").replace("\r", "\n")
    lines = [_WHITESPACE_RE.sub(" ", line).strip() for line in normalized.split("\n")]
    return "\n".join(lines).strip()


def _window_end(text: str, start: int) -> int:
    proposed = min(len(text), start + MAX_CHUNK_CHARS)
    if proposed == len(text):
        return proposed
    boundary = text.rfind(" ", start + MAX_CHUNK_CHARS // 2, proposed)
    return boundary if boundary > start else proposed


def chunk_text(text: str) -> List[Tuple[str, int, int]]:
    """Split canonical text into deterministic overlapping character windows."""

    if not text:
        return []
    chunks: List[Tuple[str, int, int]] = []
    start = 0
    while start < len(text):
        end = _window_end(text, start)
        piece = text[start:end].strip()
        if piece:
            leading = len(text[start:end]) - len(text[start:end].lstrip())
            actual_start = start + leading
            actual_end = actual_start + len(piece)
            chunks.append((piece, actual_start, actual_end))
        if end >= len(text):
            break
        next_start = max(start + 1, end - CHUNK_OVERLAP_CHARS)
        while next_start < len(text) and text[next_start].isspace():
            next_start += 1
        start = next_start
    return chunks


def _source_id(canonical: str, source_name: str) -> str:
    digest = hashlib.sha256(
        (source_name + "\0" + canonical).encode("utf-8")
    ).hexdigest()[:16]
    return "src_" + digest


def _chunk_id(source_id: str, index: int, start: int, end: int) -> str:
    return f"{source_id}:chunk:{index}:{start}-{end}"


def _ready_source(
    *,
    modality: str,
    source_name: str,
    text: str,
    metadata: Optional[Mapping[str, Any]],
    extraction_status: str,
    warnings: Optional[List[str]] = None,
) -> NormalizedSource:
    canonical = canonicalize_text(text)
    source_id = _source_id(canonical, source_name)
    source_hash = content_hash(canonical)
    chunks: List[Chunk] = []
    for index, (piece, start, end) in enumerate(chunk_text(canonical)):
        chunks.append(
            Chunk(
                chunk_id=_chunk_id(source_id, index, start, end),
                source_id=source_id,
                text=piece,
                content_hash=content_hash(piece),
                location={"start": start, "end": end},
                provenance={
                    "source_name": source_name,
                    "modality": modality,
                    "extraction_status": extraction_status,
                    "source_content_hash": source_hash,
                },
            )
        )
    return NormalizedSource(
        source_id=source_id,
        modality=modality,
        status="ready",
        source_name=source_name,
        content_hash=source_hash,
        chunks=chunks,
        warnings=list(warnings or []),
        metadata=dict(metadata or {}),
        extraction_status=extraction_status,
        canonical_text=canonical,
    )


def normalize_payload(
    payload: Mapping[str, Any], policy: Optional[PrivacyPolicy] = None
) -> NormalizedSource:
    """Normalize an API payload without pretending to extract unsupported media.

    ``extracted_text`` is accepted only as caller-supplied derived text. It is
    labeled in provenance and is not treated as evidence of successful OCR,
    transcription, or vision processing by Zenom.
    """

    policy = policy or PrivacyPolicy()
    modality = payload.get("modality", "text")
    source_name = payload.get("source_name", "inline-text")
    metadata = payload.get("metadata", {})
    if not isinstance(metadata, dict):
        raise PrivacyError("metadata must be an object")
    if not isinstance(modality, str) or modality not in SUPPORTED_MODALITIES:
        return NormalizedSource(
            source_id="rejected",
            modality=str(modality),
            status="rejected",
            source_name=str(source_name),
            content_hash=None,
            warnings=["Unsupported modality. Allowed values: text, image, audio, document, pdf."],
        )
    if not isinstance(source_name, str) or not source_name:
        raise PrivacyError("source_name must be a non-empty string")
    policy.validate_source_name(source_name)
    suffix = source_name.rsplit(".", 1)[-1].casefold()
    if suffix in {"exe", "com", "bat", "cmd", "ps1", "js", "vbs", "dll", "msi", "docm", "xlsm", "pptm"}:
        raise PrivacyError("executable and macro-enabled source types are not accepted")

    extracted_text = payload.get("extracted_text")
    if extracted_text is not None:
        policy.validate_text(extracted_text, "extracted_text")
        if not extracted_text.strip():
            extracted_text = None
    content = payload.get("content")
    if content is not None:
        policy.validate_text(content, "content")

    if modality == "text":
        if not isinstance(content, str):
            raise PrivacyError("text modality requires string content")
        if not canonicalize_text(content):
            raise PrivacyError("text content must not be empty")
        return _ready_source(
            modality=modality,
            source_name=source_name,
            text=content,
            metadata=payload.get("metadata"),
            extraction_status="native_text",
        )

    if isinstance(extracted_text, str):
        return _ready_source(
            modality=modality,
            source_name=source_name,
            text=extracted_text,
            metadata=payload.get("metadata"),
            extraction_status="caller_supplied_derived_text",
            warnings=[
                "Derived text was supplied by the caller; Zenom did not perform OCR, vision, transcription, or parsing."
            ],
        )

    encoded = payload.get("content_base64")
    if encoded is not None:
        if not isinstance(encoded, str):
            raise PrivacyError("content_base64 must be a string")
        try:
            decoded_size = len(base64.b64decode(encoded, validate=True))
        except (ValueError, binascii.Error) as exc:
            raise PrivacyError("content_base64 is not valid base64") from exc
        if decoded_size > policy.max_body_bytes:
            raise PrivacyError("encoded content exceeds the local size limit")

    return NormalizedSource(
        source_id="pending_extractor",
        modality=modality,
        status="needs_extractor",
        source_name=source_name,
        content_hash=None,
        warnings=[
            "No extractor is configured for OCR, vision, transcription, or document extraction."
        ],
        metadata=dict(payload.get("metadata") or {}),
        extraction_status="unavailable",
    )
