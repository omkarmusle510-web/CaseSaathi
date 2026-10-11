"""Deterministic multimodal normalization and safe observation extraction."""

from __future__ import annotations

import base64
import binascii
import hashlib
import re
import unicodedata
from dataclasses import dataclass
from typing import Any

from .schemas import NormalizedInput, Observation, SourceProvenance


DATE_RE = re.compile(r"\b(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2})\b")
HANDLE_RE = re.compile(r"(?<!\w)@[A-Za-z0-9_.-]{2,64}")
DEVANAGARI_RE = re.compile(r"[\u0900-\u097f]")


@dataclass
class NormalizedAttachment:
    evidence_id: str
    name: str
    mime_type: str
    status: str
    sha256: str | None
    extracted_text: str | None
    provenance: SourceProvenance
    warning: str | None = None


def normalize_text(value: str) -> str:
    value = unicodedata.normalize("NFKC", value or "")
    value = value.replace("\x00", "")
    value = re.sub(r"[ \t\r\f\v]+", " ", value)
    value = re.sub(r"\n{3,}", "\n\n", value)
    return value.strip()


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def _decode_content(attachment: dict[str, Any], max_file_bytes: int) -> tuple[bytes | None, str | None]:
    encoded = attachment.get("content_base64")
    if not encoded:
        return None, "No file content was supplied."
    if not isinstance(encoded, str) or len(encoded) > max_file_bytes * 2:
        return None, "File content exceeds the configured limit."
    try:
        content = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error):
        return None, "File content is not valid base64."
    if len(content) > max_file_bytes:
        return None, "File content exceeds the configured limit."
    return content, None


def normalize_attachment(
    attachment: dict[str, Any],
    *,
    max_file_bytes: int,
    index: int,
) -> NormalizedAttachment:
    name = str(attachment.get("name") or f"attachment-{index}")[:200]
    mime_type = str(attachment.get("mime_type") or "application/octet-stream").lower()
    evidence_id = str(attachment.get("evidence_id") or f"input_{index}")[:100]
    content, error = _decode_content(attachment, max_file_bytes)
    if error:
        return NormalizedAttachment(
            evidence_id=evidence_id,
            name=name,
            mime_type=mime_type,
            status="invalid",
            sha256=None,
            extracted_text=None,
            provenance=SourceProvenance("unknown", evidence_id, name, "not-processed"),
            warning=error,
        )

    digest = sha256_bytes(content or b"")
    supplied_text = attachment.get("extracted_text")
    if supplied_text is not None and not isinstance(supplied_text, str):
        supplied_text = None
    supplied_text = normalize_text(supplied_text or "") or None

    if mime_type in {"text/plain", "text/markdown", "application/json"}:
        try:
            text = normalize_text((content or b"").decode("utf-8"))
        except UnicodeDecodeError:
            return NormalizedAttachment(
                evidence_id, name, mime_type, "invalid", digest, None,
                SourceProvenance("document", evidence_id, name, "utf-8", None),
                "Text file is not valid UTF-8.",
            )
        return NormalizedAttachment(
            evidence_id, name, mime_type, "ready", digest, text,
            SourceProvenance("document", evidence_id, name, "text-decode", 1.0),
        )

    if supplied_text:
        return NormalizedAttachment(
            evidence_id, name, mime_type, "ready", digest, supplied_text,
            SourceProvenance("image" if mime_type.startswith("image/") else "audio" if mime_type.startswith("audio/") else "document", evidence_id, name, "caller-supplied-extraction", 0.5),
            "Extracted text was supplied by the caller and is not independently verified.",
        )

    if mime_type.startswith("image/"):
        status = "needs_extractor"
    elif mime_type.startswith("audio/"):
        status = "needs_extractor"
    elif mime_type in {"application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"}:
        status = "needs_extractor"
    else:
        status = "unsupported"
    return NormalizedAttachment(
        evidence_id, name, mime_type, status, digest, None,
        SourceProvenance("image" if mime_type.startswith("image/") else "audio" if mime_type.startswith("audio/") else "document", evidence_id, name, "no-provider"),
        "No extraction provider is configured for this modality.",
    )


def _language(text: str) -> str:
    if DEVANAGARI_RE.search(text) and re.search(r"[A-Za-z]", text):
        return "hi-en"
    if DEVANAGARI_RE.search(text):
        return "hi"
    return "en" if re.search(r"[A-Za-z]", text) else "unknown"


def normalize_input(
    question: str,
    attachments: list[dict[str, Any]] | None = None,
    *,
    conversation_context: str = "",
    max_input_chars: int = 12000,
    max_file_bytes: int = 5 * 1024 * 1024,
) -> NormalizedInput:
    question = normalize_text(question)[:max_input_chars]
    context = normalize_text(conversation_context)[:max_input_chars]
    attachments = attachments or []
    provenance: list[SourceProvenance] = [SourceProvenance("text", None, None, "user-entered", 1.0)]
    observations: list[Observation] = []
    warnings: list[str] = []
    extracted_parts: list[str] = []

    for index, raw_attachment in enumerate(attachments[:8]):
        if not isinstance(raw_attachment, dict):
            warnings.append(f"Attachment {index} is malformed and was ignored.")
            continue
        item = normalize_attachment(raw_attachment, max_file_bytes=max_file_bytes, index=index)
        provenance.append(item.provenance)
        if item.warning:
            warnings.append(f"{item.name}: {item.warning}")
        if item.extracted_text:
            extracted_parts.append(f"[Extracted from {item.name}; verify against the original evidence]\n{item.extracted_text}")

    combined = "\n\n".join(part for part in [question, context, *extracted_parts] if part)
    combined = combined[:max_input_chars]
    for value in DATE_RE.findall(combined):
        observations.append(Observation(value, "date", provenance[-1], 0.7))
    for value in HANDLE_RE.findall(combined):
        observations.append(Observation(value, "handle", provenance[-1], 0.9))

    uncertainties = [
        "Details extracted from an image, audio, or document are observations and should be checked against the original evidence."
    ] if extracted_parts else []
    urgency_indicators = [value for value in ("immediate danger", "threatening", "stalking", "repeated unwanted contact") if value in combined.lower()]
    return NormalizedInput(
        question=question,
        combined_text=combined,
        language=_language(combined),
        source_provenance=provenance,
        observations=observations,
        uncertainties=uncertainties,
        urgency_indicators=urgency_indicators,
        warnings=warnings,
    )
