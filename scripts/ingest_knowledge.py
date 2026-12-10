#!/usr/bin/env python3
"""Download, verify, extract, parse provisions, chunk, embed, and index CaseSaathi knowledge.

The script is deliberately server-side. It reads the single-source-of-truth
catalog from `data/legal_sources.json` (validated against
`data/legal_sources.schema.json`), never reads private case evidence, never places
credentials in the frontend, and never indexes unverified or low-confidence OCR
content as verified statutory text.

Examples:
    python scripts/ingest_knowledge.py --validate-catalog
    python scripts/ingest_knowledge.py --extract
    python scripts/ingest_knowledge.py --index-existing
    python scripts/ingest_knowledge.py --manifest-only
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
import unicodedata
from dataclasses import asdict, dataclass, field
from datetime import date
from pathlib import Path
from typing import Any, Callable, Iterable, Optional
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, quote, unquote, urlencode, urljoin, urlparse, urlunparse
from urllib.request import Request, urlopen

try:
    from bs4 import BeautifulSoup
except ImportError:  # pragma: no cover - optional at import time for unit tests
    BeautifulSoup = None

try:
    import jsonschema
    from jsonschema import Draft202012Validator
except ImportError:  # pragma: no cover - reported by CLI
    jsonschema = None
    Draft202012Validator = None

try:
    from pypdf import PdfReader
except ImportError:  # pragma: no cover - optional when pypdfium2 is installed
    PdfReader = None

try:
    import pypdfium2 as pdfium
except ImportError:  # pragma: no cover - optional when pypdf is installed
    pdfium = None

try:
    import pytesseract
    from pytesseract import Output as TesseractOutput
except ImportError:  # pragma: no cover - optional OCR fallback
    pytesseract = None
    TesseractOutput = None

try:
    from pdf2image import convert_from_bytes
except ImportError:  # pragma: no cover - optional render fallback
    convert_from_bytes = None


ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "data"
CATALOG_PATH = DATA_DIR / "legal_sources.json"
CATALOG_SCHEMA_PATH = DATA_DIR / "legal_sources.schema.json"
KNOWLEDGE = ROOT / "knowledge"
RAW_DIR = KNOWLEDGE / "raw"
EXTRACTED_DIR = KNOWLEDGE / "extracted"
GUIDANCE_DIR = KNOWLEDGE / "guidance"
MANIFEST_PATH = KNOWLEDGE / "manifest.json"
RETRIEVAL_DATE = date.today().isoformat()
CHUNKING_VERSION = "legal-aware-provisions-v2"
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 CaseSaathiIngest/2.1"
CURL_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
LEGACY_GOV_TLS_HOSTS = {"cybercrime.gov.in"}
MEITY_CMS_APIKEY = "4bW5t13453pa"
HTTP_MAX_RETRIES = 2
HTTP_RETRY_STATUSES = {429, 500, 502, 503, 504}
EMBEDDING_DIMENSIONS = 2048
DEFAULT_EMBEDDING_PROVIDER = "nvidia"
DEFAULT_EMBEDDING_MODEL = "nvidia/nemotron-3.5-embed-1b"
DEFAULT_NVIDIA_EMBEDDING_BASE_URL = "https://integrate.api.nvidia.com/v1"
DEFAULT_GEMINI_EMBEDDING_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
DEFAULT_EMBEDDING_BATCH_SIZE = 32
MAX_EMBEDDING_BATCH_SIZE = 64
EMBEDDING_MAX_RETRIES = 3

OCR_MIN_WORD_CHARS = 40
OCR_MIN_CONFIDENCE = 0.70
OCR_RENDER_DPI = 200
TARGET_CHUNK_TOKENS = 450
MAX_CHUNK_TOKENS = 550
OVERLAP_TOKENS = 60

TRACKING_QUERY_PARAMS = {
    "fbclid",
    "gclid",
    "mc_cid",
    "mc_eid",
    "ref",
}

DEFAULT_MAX_FRESHNESS_DAYS: dict[str, int] = {
    "faq": 30,
    "reporting_guidance": 60,
    "emergency_guidance": 60,
    "legal_aid_guidance": 60,
    "advisory": 60,
    "direction": 180,
    "rule": 180,
    "notification": 180,
    "commencement_notification": 180,
    "corrigendum": 180,
    "legislation": 365,
    "judgment": 365,
    "zenom_guidance": 180,
    "internal_guidance": 180,
}

STATUTORY_DOCUMENT_TYPES = {"legislation", "rule", "notification", "commencement_notification", "corrigendum", "direction"}

_MONTHS = {
    "january": 1, "jan": 1,
    "february": 2, "feb": 2,
    "march": 3, "mar": 3,
    "april": 4, "apr": 4,
    "may": 5,
    "june": 6, "jun": 6,
    "july": 7, "jul": 7,
    "august": 8, "aug": 8,
    "september": 9, "sep": 9, "sept": 9,
    "october": 10, "oct": 10,
    "november": 11, "nov": 11,
    "december": 12, "dec": 12,
}


class CatalogValidationError(ValueError):
    """Raised when the legal source catalog fails JSON Schema or semantic validation."""

    def __init__(self, errors: list[str]):
        self.errors = errors
        super().__init__("; ".join(errors))


@dataclass
class ProvisionOverride:
    provision_type: str
    provision_number: str
    commencement_status: str
    subsection_number: Optional[str] = None
    clause_number: Optional[str] = None
    effective_from: Optional[str] = None
    effective_to: Optional[str] = None
    commencement_notification: Optional[str] = None
    notes: Optional[str] = None


@dataclass
class SourceSpec:
    key: str
    title: str
    publisher: str
    source_url: str
    document_type: str
    source_tier: str = "curated_official"
    jurisdiction: str = "India"
    commencement_status: str = "unknown"
    audience_scope: str = "general_public"
    expected_terms: list[str] = field(default_factory=list)
    source_kind: str = "pdf"
    review_status: str = "pending_review"
    short_title: Optional[str] = None
    authority_name: Optional[str] = None
    canonical_url: Optional[str] = None
    territorial_scope: Optional[str] = None
    language: str = "en"
    version: Optional[str] = None
    act_number: Optional[str] = None
    notification_number: Optional[str] = None
    enactment_date: Optional[str] = None
    publication_date: Optional[str] = None
    effective_from: Optional[str] = None
    effective_to: Optional[str] = None
    resolver: Optional[str] = None
    supersedes: list[str] = field(default_factory=list)
    related_documents: list[str] = field(default_factory=list)
    provision_overrides: list[ProvisionOverride] = field(default_factory=list)
    metadata: dict[str, Any] = field(default_factory=dict)

    @property
    def kind(self) -> str:
        return self.source_kind

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> "SourceSpec":
        overrides = [
            item if isinstance(item, ProvisionOverride) else ProvisionOverride(**item)
            for item in raw.get("provision_overrides") or []
        ]
        source_kind = raw.get("source_kind") or raw.get("kind") or "pdf"
        return cls(
            key=raw["key"],
            title=raw["title"],
            publisher=raw["publisher"],
            source_url=raw["source_url"],
            document_type=raw["document_type"],
            source_tier=raw.get("source_tier", "curated_official"),
            jurisdiction=raw.get("jurisdiction", "India"),
            commencement_status=raw.get("commencement_status", "unknown"),
            audience_scope=raw.get("audience_scope", "general_public"),
            expected_terms=list(raw.get("expected_terms") or []),
            source_kind=source_kind,
            review_status=raw.get("review_status", "pending_review"),
            short_title=raw.get("short_title"),
            authority_name=raw.get("authority_name"),
            canonical_url=raw.get("canonical_url"),
            territorial_scope=raw.get("territorial_scope"),
            language=raw.get("language") or "en",
            version=raw.get("version"),
            act_number=raw.get("act_number"),
            notification_number=raw.get("notification_number"),
            enactment_date=raw.get("enactment_date"),
            publication_date=raw.get("publication_date"),
            effective_from=raw.get("effective_from"),
            effective_to=raw.get("effective_to"),
            resolver=raw.get("resolver"),
            supersedes=list(raw.get("supersedes") or []),
            related_documents=list(raw.get("related_documents") or []),
            provision_overrides=overrides,
            metadata=dict(raw.get("metadata") or {}),
        )


@dataclass
class ProvisionRecord:
    provision_key: str
    act_key: str
    provision_type: str
    provision_number: str
    subsection_number: Optional[str]
    clause_number: Optional[str]
    parent_provision_key: Optional[str]
    chapter_number: Optional[str]
    heading: Optional[str]
    provision_text: str
    proviso_text: Optional[str]
    explanation_text: Optional[str]
    illustration_text: Optional[str]
    amendment_notes: Optional[str]
    jurisdiction: str
    source_url: str
    page_start: Optional[int]
    page_end: Optional[int]
    publication_date: Optional[str]
    effective_from: Optional[str]
    effective_to: Optional[str]
    commencement_status: str
    commencement_notification: Optional[str]
    version: str
    content_hash: str
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass
class ChunkRecord:
    chunk_id: str
    chunk_index: int
    content: str
    content_hash: str
    token_count: int
    section_ref: Optional[str]
    chapter_ref: Optional[str]
    heading: Optional[str]
    page_start: Optional[int]
    page_end: Optional[int]
    source_url: str
    document_version: Optional[str]
    metadata: dict[str, Any]
    subsection_ref: Optional[str] = None
    clause_ref: Optional[str] = None
    provision_key: Optional[str] = None
    has_proviso: bool = False
    has_explanation: bool = False
    ocr_confidence: Optional[float] = None
    needs_manual_review: bool = False
    embedding: Optional[list[float]] = None
    embedding_model: Optional[str] = None


def load_dotenv(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


DOTENV = {
    **load_dotenv(ROOT / ".env"),
    **load_dotenv(ROOT / ".env.local"),
}


def env(name: str, default: Optional[str] = None) -> Optional[str]:
    return os.environ.get(name) or DOTENV.get(name) or default


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def sha256_text(value: str) -> str:
    return sha256_bytes(value.encode("utf-8"))


def canonicalize(text: str) -> str:
    text = unicodedata.normalize("NFKC", text).replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text)
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.split("\n")]
    return "\n".join(lines).strip()


def normalize_match_text(text: str) -> str:
    """Collapse Unicode compatibility forms, whitespace, line breaks, and control chars for matching."""
    cleaned = unicodedata.normalize("NFKC", text or "")
    cleaned = re.sub(r"[\x00-\x1f\x7f\s]+", " ", cleaned).strip()
    return cleaned.casefold()


def canonicalize_url(url: str) -> str:
    """Normalize https:// and workspace:// URLs, percent-encode paths, and strip tracking params."""
    raw = (url or "").strip()
    if not raw:
        raise ValueError("URL cannot be empty")
    parsed = urlparse(raw)
    scheme = parsed.scheme.lower()
    if scheme == "workspace":
        clean_path = re.sub(r"/{2,}", "/", parsed.path)
        return f"workspace://{parsed.netloc}{clean_path}"
    if scheme != "https":
        raise ValueError(f"Only https:// or workspace:// URLs are supported, got: {url}")
    host = (parsed.hostname or "").lower()
    if not host:
        raise ValueError(f"URL is missing a host: {url}")
    port = parsed.port
    netloc = f"{host}:{port}" if port and port != 443 else host
    raw_path = re.sub(r"/{2,}", "/", parsed.path or "/")
    path = quote(unquote(raw_path), safe="/:@-._~!$&'()*+,;=")
    filtered_query = [
        (key, value)
        for key, value in parse_qsl(parsed.query, keep_blank_values=True)
        if key.lower() not in TRACKING_QUERY_PARAMS and not key.lower().startswith("utm_")
    ]
    query = urlencode(filtered_query, doseq=True)
    return urlunparse((scheme, netloc, path, "", query, ""))


def parse_iso_date(value: Optional[str], field_name: str) -> Optional[date]:
    if value is None:
        return None
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise ValueError(f"{field_name} has invalid ISO calendar date '{value}'") from exc


def resolve_workspace_path(source_url: str) -> Path:
    if not source_url.startswith("workspace://"):
        raise ValueError(f"Not a workspace URL: {source_url}")
    relative = source_url[len("workspace://"):].lstrip("/")
    candidate = (ROOT / relative).resolve()
    try:
        candidate.relative_to(ROOT.resolve())
    except ValueError as exc:
        raise ValueError(f"Workspace path escapes repository root: {source_url}") from exc
    return candidate


def load_catalog(
    catalog_path: Path = CATALOG_PATH,
    schema_path: Path = CATALOG_SCHEMA_PATH,
    *,
    verify_workspace_files: bool = False,
) -> tuple[list[SourceSpec], dict[str, Any]]:
    """Load and validate data/legal_sources.json against data/legal_sources.schema.json."""
    if jsonschema is None or Draft202012Validator is None:
        raise RuntimeError("jsonschema is required to validate the legal source catalog")
    if not schema_path.is_file():
        raise CatalogValidationError([f"catalog schema file not found: {schema_path}"])
    if not catalog_path.is_file():
        raise CatalogValidationError([f"legal source catalog not found: {catalog_path}"])

    try:
        schema = json.loads(schema_path.read_text(encoding="utf-8"))
        raw_catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise CatalogValidationError([f"invalid JSON in catalog or schema: {exc}"]) from exc

    validator = Draft202012Validator(schema)
    schema_errors = sorted(validator.iter_errors(raw_catalog), key=lambda err: list(err.path))
    errors: list[str] = []
    for err in schema_errors:
        loc = ".".join(str(part) for part in err.path) or "<root>"
        errors.append(f"{loc}: {err.message}")
    if errors:
        raise CatalogValidationError(errors)

    specs: list[SourceSpec] = []
    seen_keys: set[str] = set()
    seen_urls: dict[str, str] = {}
    warnings: list[str] = []

    for index, item in enumerate(raw_catalog):
        key = item["key"]
        if key in seen_keys:
            errors.append(f"[{index}] duplicate catalog key '{key}'")
        seen_keys.add(key)

        try:
            canon = canonicalize_url(item.get("canonical_url") or item["source_url"])
        except ValueError as exc:
            errors.append(f"[{key}] {exc}")
            canon = item["source_url"]

        metadata = item.get("metadata") or {}
        if canon in seen_urls and not metadata.get("allow_shared_canonical_url"):
            errors.append(f"[{key}] duplicate canonical_url '{canon}' already used by '{seen_urls[canon]}'")
        seen_urls.setdefault(canon, key)

        for field_name in ("enactment_date", "publication_date", "effective_from", "effective_to"):
            try:
                parse_iso_date(item.get(field_name), f"{key}.{field_name}")
            except ValueError as exc:
                errors.append(str(exc))

        eff_from = item.get("effective_from")
        eff_to = item.get("effective_to")
        if eff_from and eff_to and eff_from > eff_to:
            errors.append(f"[{key}] effective_from ({eff_from}) cannot be after effective_to ({eff_to})")

        if key in (item.get("supersedes") or []):
            errors.append(f"[{key}] document cannot supersede itself")

        if item.get("source_tier") == "internal_guidance":
            if not item["source_url"].startswith("workspace://"):
                errors.append(f"[{key}] internal_guidance must use workspace:// source_url")
            if item.get("commencement_status") not in {"guidance_active", "superseded", "unknown"}:
                errors.append(f"[{key}] internal_guidance cannot use legislative commencement_status '{item.get('commencement_status')}'")

        if item.get("source_kind") == "markdown" and verify_workspace_files:
            try:
                path = resolve_workspace_path(item["source_url"])
                if not path.is_file():
                    errors.append(f"[{key}] workspace guidance file missing: {path}")
            except ValueError as exc:
                errors.append(f"[{key}] {exc}")

        for ov_idx, ov in enumerate(item.get("provision_overrides") or []):
            for ov_field in ("effective_from", "effective_to"):
                try:
                    parse_iso_date(ov.get(ov_field), f"{key}.provision_overrides[{ov_idx}].{ov_field}")
                except ValueError as exc:
                    errors.append(str(exc))
            if ov.get("effective_from") and ov.get("effective_to") and ov["effective_from"] > ov["effective_to"]:
                errors.append(f"[{key}.provision_overrides[{ov_idx}]] effective_from cannot be after effective_to")

        specs.append(SourceSpec.from_dict(item))

    if verify_workspace_files and GUIDANCE_DIR.is_dir():
        registered_guidance = {
            Path(spec.source_url[len("workspace://"):]).name
            for spec in specs
            if spec.source_url.startswith("workspace://knowledge/guidance/")
        }
        for path in sorted(GUIDANCE_DIR.glob("*.md")):
            if path.name not in registered_guidance:
                warnings.append(f"unregistered guidance markdown file in knowledge/guidance/: {path.name}")

    if errors:
        raise CatalogValidationError(errors)

    summary = {
        "valid": True,
        "count": len(specs),
        "by_tier": _count_by(specs, lambda s: s.source_tier),
        "by_type": _count_by(specs, lambda s: s.document_type),
        "by_jurisdiction": _count_by(specs, lambda s: s.jurisdiction),
        "warnings": warnings,
    }
    return specs, summary


def _count_by(items: Iterable[Any], key_fn: Callable[[Any], str]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for item in items:
        label = key_fn(item)
        counts[label] = counts.get(label, 0) + 1
    return counts


def validate_catalog(
    catalog_path: Path = CATALOG_PATH,
    schema_path: Path = CATALOG_SCHEMA_PATH,
    *,
    verify_workspace_files: bool = True,
) -> dict[str, Any]:
    _, summary = load_catalog(catalog_path, schema_path, verify_workspace_files=verify_workspace_files)
    return summary


def source_specs(
    source_keys: Optional[Iterable[str]] = None,
    *,
    catalog_path: Path = CATALOG_PATH,
    schema_path: Path = CATALOG_SCHEMA_PATH,
) -> list[SourceSpec]:
    specs, _ = load_catalog(catalog_path, schema_path, verify_workspace_files=False)
    if source_keys is None:
        return specs
    requested = {key.strip() for key in source_keys if key and key.strip()}
    if not requested:
        return specs
    filtered = [spec for spec in specs if spec.key in requested]
    missing = sorted(requested - {spec.key for spec in filtered})
    if missing:
        raise CatalogValidationError([f"unknown source_key(s): {', '.join(missing)}"])
    return filtered


def assess_source_freshness(
    spec: SourceSpec,
    retrieval_date: Optional[str],
    *,
    as_of_date: Optional[str] = None,
) -> dict[str, Any]:
    ref_day = parse_iso_date(as_of_date or RETRIEVAL_DATE, "as_of_date") or date.today()
    max_age_days = int(spec.metadata.get("max_age_days") or DEFAULT_MAX_FRESHNESS_DAYS.get(spec.document_type, 180))
    warnings: list[str] = []

    if spec.commencement_status in {"superseded", "repealed"}:
        status = "superseded"
        warnings.append(f"{spec.key} is marked {spec.commencement_status}")
    elif spec.effective_to and spec.effective_to < ref_day.isoformat():
        status = "superseded"
        warnings.append(f"{spec.key} effective_to ({spec.effective_to}) precedes {ref_day.isoformat()}")
    elif spec.commencement_status == "future_commencement" or (spec.effective_from and spec.effective_from > ref_day.isoformat()):
        status = "future_commencement"
    elif not retrieval_date:
        status = "unverified"
        warnings.append(f"{spec.key} has no retrieval_date")
    else:
        retrieved = parse_iso_date(retrieval_date, f"{spec.key}.retrieval_date")
        age_days = (ref_day - retrieved).days if retrieved else 0
        if age_days > max_age_days:
            status = "stale"
            warnings.append(f"{spec.key} retrieved {age_days} days ago (threshold {max_age_days}d)")
        else:
            status = "fresh"
        return {
            "freshness_status": status,
            "age_days": age_days,
            "max_age_days": max_age_days,
            "warnings": warnings,
        }

    return {
        "freshness_status": status,
        "age_days": None,
        "max_age_days": max_age_days,
        "warnings": warnings,
    }


class HttpFetchError(RuntimeError):
    def __init__(
        self,
        message: str,
        *,
        status_code: Optional[int] = None,
        content_type: str = "",
        final_url: str = "",
        extraction_status: str = "failed_transport",
    ):
        super().__init__(message)
        self.status_code = status_code
        self.content_type = content_type
        self.final_url = final_url
        self.extraction_status = extraction_status


_LAST_HTTP_META: dict[str, dict[str, Any]] = {}


def extract_pdf_bytes(body: bytes) -> tuple[bytes, int]:
    """Locate %PDF- signature within the first 1024 bytes and trim leading BOM/junk bytes."""
    if not body:
        return b"", -1
    idx = body[:1024].find(b"%PDF-")
    if idx == -1:
        return b"", -1
    return body[idx:], idx


def detect_html_error_or_challenge(body: bytes, http_status: Optional[int] = None) -> Optional[str]:
    """Identify HTML error pages, WAF/Cloudflare challenges, or anti-bot stubs."""
    if not body:
        return "empty response body"
    prefix = body[:4096].decode("utf-8", "replace").casefold()
    stripped = prefix.lstrip()
    is_html = stripped.startswith(("<!doctype", "<html", "<head", "<body"))
    if http_status is not None and http_status >= 400:
        return f"HTTP {http_status} error page"
    if not is_html:
        return None
    challenge_markers = (
        "attention required! | cloudflare",
        "cf-browser-verification",
        "checking your browser before accessing",
        "just a moment...",
        "access denied",
        "request blocked",
        "page not found",
        "404 not found",
        "error 404",
        "the requested url was not found",
        "service temporarily unavailable",
    )
    for marker in challenge_markers:
        if marker in stripped:
            return f"HTML error or anti-bot challenge ({marker})"
    return None


def looks_like_pdf(body: bytes, content_type: str = "") -> bool:
    """Validate PDF signature (%PDF- within first 1024 bytes) and reject disguised HTML."""
    if not body:
        return False
    stripped = body[:512].lstrip().lower()
    if stripped.startswith((b"<!doctype", b"<html", b"<head", b"<body", b"<?xml")):
        return False
    _, idx = extract_pdf_bytes(body)
    return idx != -1


def _is_transient_fetch_error(exc: Exception) -> bool:
    if isinstance(exc, HttpFetchError) and exc.status_code in HTTP_RETRY_STATUSES:
        return True
    if isinstance(exc, HTTPError) and exc.code in HTTP_RETRY_STATUSES:
        return True
    msg = str(exc).casefold()
    return any(tok in msg for tok in ("429", "502", "503", "504", "reset by peer", "could not resolve host", "getaddrinfo failed"))


def _curl_fetch(url: str, *, referer: Optional[str] = None, allow_insecure_tls: bool = False, timeout: int = 60) -> tuple[bytes, int, str, str]:
    curl_args = [
        "curl.exe", "-sS", "-L",
        "--connect-timeout", "10",
        "--speed-limit", "512",
        "--speed-time", "15",
        "--max-time", str(timeout),
        "-A", CURL_USER_AGENT,
        "-H", "Accept: application/pdf,text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "-H", "Accept-Language: en-IN,en-US;q=0.9,en;q=0.8",
        "-w", "\n__CURL_META__%{http_code}|%{content_type}|%{url_effective}",
    ]
    if referer:
        curl_args.extend(["-e", referer])
    elif "mha.gov.in" in url:
        curl_args.extend(["-e", "https://www.mha.gov.in/"])
    if allow_insecure_tls:
        curl_args.append("-k")
    curl_args.append(url)
    proc = subprocess.run(curl_args, capture_output=True, timeout=timeout + 15)
    raw = proc.stdout or b""
    marker = b"\n__CURL_META__"
    idx = raw.rfind(marker)
    if idx == -1:
        stderr_txt = (proc.stderr or b"").decode("utf-8", "replace").strip()
        raise HttpFetchError(stderr_txt or f"curl exited with code {proc.returncode}", final_url=url)
    body = raw[:idx]
    meta_parts = raw[idx + len(marker):].decode("utf-8", "replace").strip().split("|", 2)
    status_code = int(meta_parts[0]) if meta_parts[0].isdigit() else 0
    raw_ct = (meta_parts[1] if len(meta_parts) > 1 else "").split(";")[0].strip().lower()
    eff_url = meta_parts[2].strip() if len(meta_parts) > 2 and meta_parts[2].strip() else url
    if proc.returncode != 0 and status_code == 0:
        stderr_txt = (proc.stderr or b"").decode("utf-8", "replace").strip()
        raise HttpFetchError(stderr_txt or f"curl error {proc.returncode}", final_url=eff_url)
    if status_code >= 400 or status_code == 0:
        raise HttpFetchError(
            f"HTTP {status_code or 'error'} from {eff_url}",
            status_code=status_code or None,
            content_type=raw_ct,
            final_url=eff_url,
            extraction_status="failed_http_error",
        )
    if not raw_ct:
        raw_ct = "application/pdf" if looks_like_pdf(body) else "text/html"
    return body, status_code, raw_ct, eff_url


def request_bytes(
    url: str,
    *,
    referer: Optional[str] = None,
    retries: int = HTTP_MAX_RETRIES,
    timeout: int = 18,
    extra_headers: Optional[dict[str, str]] = None,
) -> tuple[bytes, str, str, Optional[str]]:
    clean_url = canonicalize_url(url)
    host = (urlparse(clean_url).hostname or "").lower()
    allow_insecure = host in LEGACY_GOV_TLS_HOSTS
    parsed_origin = f"{urlparse(clean_url).scheme}://{urlparse(clean_url).netloc}/"
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/pdf,text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-IN,en-US;q=0.9,en;q=0.8",
        "Referer": referer or parsed_origin,
        **(extra_headers or {}),
    }

    last_error: Optional[Exception] = None
    for attempt in range(retries):
        if attempt > 0:
            time.sleep(0.6 * (2 ** (attempt - 1)))
        req = Request(clean_url, headers=headers)
        urllib_err: Optional[Exception] = None
        try:
            with urlopen(req, timeout=timeout) as response:
                body = response.read()
                status_code = getattr(response, "status", 200) or 200
                ct = (response.headers.get_content_type() or "").lower()
                eff_url = canonicalize_url(response.geturl() or clean_url)
                _LAST_HTTP_META[clean_url] = {"http_status": status_code, "content_type": ct, "final_url": eff_url}
                _LAST_HTTP_META[eff_url] = {"http_status": status_code, "content_type": ct, "final_url": eff_url}
                return body, ct, eff_url, None
        except HTTPError as exc:
            urllib_err = exc
            if exc.code == 404:
                eff_url = canonicalize_url(getattr(exc, "url", None) or clean_url)
                _LAST_HTTP_META[clean_url] = {"http_status": 404, "content_type": "text/html", "final_url": eff_url}
                last_error = HttpFetchError(f"HTTP 404 Not Found: {eff_url}", status_code=404, content_type="text/html", final_url=eff_url, extraction_status="failed_http_error")
                break
        except Exception as exc:  # noqa: BLE001
            urllib_err = exc

        if extra_headers:
            # Skip unauthenticated curl if custom API headers were passed only when urllib failed with non-403; still pass headers below.
            pass
        try:
            if extra_headers:
                curl_extra_cmd = [
                    "curl.exe", "-sS", "-L", "--max-time", str(max(timeout, 60)), "-A", CURL_USER_AGENT,
                    "-w", "\n__CURL_META__%{http_code}|%{content_type}|%{url_effective}",
                ]
                for hk, hv in extra_headers.items():
                    curl_extra_cmd.extend(["-H", f"{hk}: {hv}"])
                if referer:
                    curl_extra_cmd.extend(["-e", referer])
                if allow_insecure:
                    curl_extra_cmd.append("-k")
                curl_extra_cmd.append(clean_url)
                proc = subprocess.run(curl_extra_cmd, capture_output=True, timeout=max(timeout, 60) + 15)
                raw = proc.stdout or b""
                idx = raw.rfind(b"\n__CURL_META__")
                if idx == -1:
                    raise HttpFetchError(f"curl error for {clean_url}")
                body = raw[:idx]
                meta = raw[idx + 14:].decode("utf-8", "replace").strip().split("|", 2)
                status_code = int(meta[0]) if meta[0].isdigit() else 0
                ct = (meta[1] if len(meta) > 1 else "").split(";")[0].strip().lower()
                eff_url = meta[2].strip() if len(meta) > 2 and meta[2].strip() else clean_url
                if status_code >= 400 or status_code == 0:
                    raise HttpFetchError(f"HTTP {status_code or 'error'} from {eff_url}", status_code=status_code or None, content_type=ct, final_url=eff_url, extraction_status="failed_http_error")
            else:
                body, status_code, ct, eff_url = _curl_fetch(clean_url, referer=referer, allow_insecure_tls=allow_insecure, timeout=max(timeout, 60))
            try:
                eff_url_norm = canonicalize_url(eff_url)
            except Exception:
                eff_url_norm = clean_url
            warn = f"Python HTTPS retrieval failed ({urllib_err}); curl fallback used"
            if allow_insecure:
                warn += " with portal-allowlisted legacy TLS compatibility (-k)"
            _LAST_HTTP_META[clean_url] = {"http_status": status_code, "content_type": ct, "final_url": eff_url_norm}
            _LAST_HTTP_META[eff_url_norm] = {"http_status": status_code, "content_type": ct, "final_url": eff_url_norm}
            return body, ct, eff_url_norm, warn
        except HttpFetchError as curl_err:
            _LAST_HTTP_META[clean_url] = {"http_status": curl_err.status_code, "content_type": curl_err.content_type, "final_url": curl_err.final_url or clean_url}
            last_error = curl_err
            if not _is_transient_fetch_error(curl_err):
                break
        except Exception as curl_exc:  # noqa: BLE001
            last_error = HttpFetchError(f"Download failed ({curl_exc}; prior urllib error: {urllib_err})", final_url=clean_url)
            if not _is_transient_fetch_error(last_error):
                break

    if last_error is not None:
        raise last_error
    raise HttpFetchError(f"Download failed for {clean_url}", final_url=clean_url)


def _fetch_meity_collection_links(spec: SourceSpec, body: bytes, final_url: str) -> list[dict[str, str]]:
    """Discover child PDF links from MeitY's Next.js WP-JSON CMS endpoint."""
    slug = str(spec.metadata.get("meity_slug") or "").strip()
    if not slug:
        m_next = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', body.decode("utf-8", "replace"), re.S)
        if m_next:
            try:
                ndata = json.loads(m_next.group(1))
                childslug = str(((ndata.get("props") or {}).get("pageProps") or {}).get("childslug") or "")
                slug = re.sub(r"-[A-Za-z0-9]{11}$", "", childslug)
            except Exception:
                slug = ""
    if not slug:
        last_seg = urlparse(final_url).path.rstrip("/").split("/")[-1]
        slug = re.sub(r"-[A-Za-z0-9]{11}$", "", last_seg)

    apikey = str(spec.metadata.get("meity_apikey") or MEITY_CMS_APIKEY)
    hdrs = {"apikey": apikey, "Content-Type": "application/json", "Origin": "https://www.meity.gov.in", "Referer": final_url}
    slug_aliases = {slug}
    if slug.endswith("-2"):
        slug_aliases.add(slug[:-2])
    max_pages = int(spec.metadata.get("meity_max_pages") or 5)
    include_patterns = [str(p).casefold() for p in (spec.metadata.get("include_title_patterns") or [])]
    exclude_patterns = [str(p).casefold() for p in (spec.metadata.get("exclude_title_patterns") or [])]

    discovered: list[dict[str, str]] = []
    for page_num in range(1, max_pages + 1):
        api_url = f"https://www.meity.gov.in/cms/wp-json/document/documents?type=Act%20and%20policies&limit=10&page={page_num}"
        raw_json, _, _, _ = request_bytes(api_url, referer=final_url, retries=2, timeout=25, extra_headers=hdrs)
        payload = json.loads(raw_json.decode("utf-8", "replace"))
        posts = payload.get("posts") or []
        if not posts:
            break
        matched_slug = False
        for post in posts:
            p_slug = str(post.get("post_name") or "")
            if p_slug not in slug_aliases:
                continue
            matched_slug = True
            for file_entry in ((post.get("acf_data") or {}).get("file") or []):
                pdf_obj = file_entry.get("pdf") if isinstance(file_entry.get("pdf"), dict) else {}
                pdf_url = str(pdf_obj.get("url") or "").strip()
                if not pdf_url.lower().startswith("https://"):
                    continue
                title = " ".join(str(file_entry.get("title") or post.get("post_title") or spec.title).split())
                t_low = f"{title} {pdf_url}".casefold()
                if include_patterns and not any(pat in t_low for pat in include_patterns):
                    continue
                if exclude_patterns and any(pat in t_low for pat in exclude_patterns):
                    continue
                file_date = str(file_entry.get("file_date") or "").strip()
                pub_iso = None
                dm = re.match(r"^(\d{2})\.(\d{2})\.(\d{4})$", file_date)
                if dm:
                    pub_iso = f"{dm.group(3)}-{dm.group(2)}-{dm.group(1)}"
                discovered.append({"url": pdf_url, "title": title, "publication_date": pub_iso or ""})
        if matched_slug and discovered:
            break
    return discovered


def resolve_collection_links(spec: SourceSpec) -> list[SourceSpec]:
    referer = spec.metadata.get("referer")
    body, _, final_url, _ = request_bytes(spec.source_url, referer=referer)
    if BeautifulSoup is None:
        raise RuntimeError("beautifulsoup4 is required to resolve official collection pages")
    soup = BeautifulSoup(body, "html.parser")
    raw_frames = [
        urljoin(final_url, frame.get("src", ""))
        for frame in soup.find_all(["frame", "iframe"])
        if frame.get("src")
    ]
    for element in soup(["script", "style", "nav", "footer", "header"]):
        element.decompose()

    candidates: list[tuple[str, str, Optional[str]]] = []
    for anchor in soup.select("a[href]"):
        href_raw = urljoin(final_url, anchor.get("href", ""))
        if not href_raw.lower().startswith("https://"):
            continue
        text = " ".join(anchor.get_text(" ", strip=True).split())
        candidates.append((canonicalize_url(href_raw), text, None))

    # Follow HTML framesets if primary document had no direct file anchors
    if not candidates and raw_frames:
        for frame_url in raw_frames[:4]:
            if not frame_url.lower().startswith("https://"):
                continue
            try:
                f_body, _, f_eff, _ = request_bytes(frame_url, referer=final_url, retries=2, timeout=20)
            except Exception:
                continue
            f_soup = BeautifulSoup(f_body, "html.parser")
            for el in f_soup(["script", "style", "nav", "footer", "header"]):
                el.decompose()
            for anchor in f_soup.select("a[href]"):
                href_raw = urljoin(f_eff, anchor.get("href", ""))
                if href_raw.lower().startswith("https://"):
                    text = " ".join(anchor.get_text(" ", strip=True).split())
                    candidates.append((canonicalize_url(href_raw), text, None))

    # Handle Next.js SPA document collections on MeitY via official WP-JSON CMS API
    meity_entries: list[dict[str, str]] = []
    if not candidates and urlparse(final_url).hostname and "meity.gov.in" in urlparse(final_url).hostname:
        meity_entries = _fetch_meity_collection_links(spec, body, final_url)
        for item in meity_entries:
            candidates.append((canonicalize_url(item["url"]), item["title"], item.get("publication_date") or None))

    found: list[SourceSpec] = []
    seen_urls: set[str] = set()
    seen_keys: set[str] = set()

    for href, text, discovered_pub_date in candidates:
        if href in seen_urls:
            continue
        haystack = f"{text} {href}".casefold()
        if not any(token in haystack for token in (".pdf", "download", "document", "file", "bitstream")):
            continue

        if spec.resolver == "it-act":
            if not any(token in haystack for token in ("information technology", "it act", "information_technology", "it_act", "itbill", "it_amendment", "jan vishwas", "adjudicating")):
                continue
            normalized = re.sub(r"[^a-z0-9]+", "-", text.casefold()).strip("-") or "document"
            if len([c for c in candidates]) == 1 and spec.metadata.get("child_key"):
                child_key = str(spec.metadata["child_key"])
                child_title = "Information Technology Act, 2000"
            elif spec.metadata.get("child_key") and ("itbill_2000" in href.lower() or "a2000-21" in href.lower() or text.casefold() in {"it act 2000", "information technology act, 2000", "information technology act 2000 pdf"}):
                child_key = str(spec.metadata["child_key"])
                child_title = text or "Information Technology Act, 2000"
            else:
                child_key = f"{spec.key}-{normalized[:56]}"
                child_title = text or spec.title
            child_type = "notification" if ("notification" in haystack or "gazette" in haystack) else "legislation"
        elif spec.resolver == "dpdp-rules":
            if not any(token in haystack for token in ("data protection", "dpdp", "rules", "corrigendum", "commencement", "notification", "timeline", "establishment", "board")):
                continue
            normalized = re.sub(r"[^a-z0-9]+", "-", text.casefold()).strip("-") or "document"
            child_key = f"{spec.key}-{normalized[:56]}"
            child_title = text or spec.title
            if "corrigend" in haystack:
                child_type = "corrigendum"
            elif "commencement" in haystack or "timeline" in haystack or "notification" in haystack or "establishment" in haystack or "members" in haystack:
                child_type = "notification"
            else:
                child_type = "rule"
        elif spec.resolver == "indiacode-pdf":
            if "/bitstream/" not in href.lower() and not href.lower().endswith(".pdf"):
                continue
            child_key = spec.metadata.get("child_key") or f"{spec.key}-pdf"
            child_title = spec.title
            child_type = spec.document_type
        elif spec.resolver == "pocso-rules":
            if not any(token in haystack for token in ("pocso", "protection of children", "rules")):
                continue
            normalized = re.sub(r"[^a-z0-9]+", "-", text.casefold()).strip("-") or "document"
            child_key = f"{spec.key}-{normalized[:56]}"
            child_title = text or spec.title
            child_type = "rule"
        elif spec.resolver == "i4c-manuals":
            if not any(token in haystack for token in ("manual", "ncrp", "1930", "cyber", "sop", "handbook")):
                continue
            normalized = re.sub(r"[^a-z0-9]+", "-", text.casefold()).strip("-") or "document"
            child_key = f"{spec.key}-{normalized[:56]}"
            child_title = text or spec.title
            child_type = "reporting_guidance"
        else:
            normalized = re.sub(r"[^a-z0-9]+", "-", text.casefold()).strip("-") or "document"
            child_key = f"{spec.key}-{normalized[:56]}"
            child_title = text or spec.title
            child_type = spec.document_type

        if not (
            href.lower().endswith(".pdf")
            or ".pdf?" in href.lower()
            or "/sites/" in href.lower()
            or "/static/" in href.lower()
            or "/bitstream/" in href.lower()
        ):
            continue

        # Disambiguate rare key collisions when different child URLs map to truncated slug prefixes
        base_child_key = child_key
        suffix_num = 2
        while child_key in seen_keys:
            child_key = f"{base_child_key[:56]}-{suffix_num}"
            suffix_num += 1
        seen_urls.add(href)
        seen_keys.add(child_key)

        child_expected = list(spec.expected_terms)
        if child_type == "corrigendum" and spec.resolver == "dpdp-rules":
            child_expected = ["MINISTRY OF ELECTRONICS"]
        elif child_type == "notification" and spec.resolver == "dpdp-rules":
            child_expected = ["DATA PROTECTION"]
        elif spec.resolver == "it-act" and child_key != spec.metadata.get("child_key"):
            child_expected = ["INFORMATION TECHNOLOGY"]

        found.append(SourceSpec(
            key=child_key,
            title=child_title,
            short_title=spec.short_title,
            publisher=spec.publisher,
            authority_name=spec.authority_name,
            source_url=href,
            canonical_url=href,
            document_type=child_type,
            source_tier=spec.source_tier,
            jurisdiction=spec.jurisdiction,
            territorial_scope=spec.territorial_scope,
            language=spec.language,
            version=spec.version,
            act_number=spec.act_number,
            notification_number=spec.notification_number,
            enactment_date=spec.enactment_date,
            publication_date=discovered_pub_date or spec.publication_date,
            effective_from=spec.effective_from,
            effective_to=spec.effective_to,
            commencement_status=spec.commencement_status,
            audience_scope=spec.audience_scope,
            expected_terms=child_expected,
            source_kind="pdf",
            resolver=None,
            supersedes=list(spec.supersedes),
            related_documents=list(dict.fromkeys([*spec.related_documents, spec.key])),
            review_status=spec.review_status,
            provision_overrides=list(spec.provision_overrides),
            metadata={**spec.metadata, "collection_url": spec.source_url, "collection_key": spec.key, "collection_link_text": text},
        ))
        if spec.resolver == "indiacode-pdf":
            break

    if not found:
        raise RuntimeError(f"no qualifying official PDF links found on {spec.source_url}")
    return found


def is_unusable_page_text(text: str) -> tuple[bool, Optional[str]]:
    cleaned = (text or "").strip()
    word_chars = len(re.sub(r"\W+", "", cleaned))
    if word_chars < OCR_MIN_WORD_CHARS:
        return True, f"missing or sparse embedded text ({word_chars} word chars < {OCR_MIN_WORD_CHARS})"
    if cleaned.count("\ufffd") >= 3 or len(re.findall(r"\(cid:\d+\)", cleaned)) >= 3:
        return True, "garbled replacement or CID glyph encoding"
    allowed = sum(
        1
        for ch in cleaned
        if unicodedata.category(ch)[0] in {"L", "N", "M", "Z"}
        or ch in ".,;:()-/'\"—–―[]%₹§&\n\t"
    )
    if len(cleaned) >= 40 and (allowed / len(cleaned)) < 0.70:
        return True, "garbled or non-textual character distribution"
    return False, None


def resolve_tesseract_cmd() -> Optional[str]:
    candidates = [
        env("TESSERACT_CMD"),
        shutil.which("tesseract"),
        r"C:\Program Files\Tesseract-OCR\tesseract.exe",
        r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe",
    ]
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return str(candidate)
    return None


def _extract_native_pages_pypdf(body: bytes) -> list[dict[str, Any]]:
    if PdfReader is None:
        raise RuntimeError("pypdf is not installed")
    reader = PdfReader(io.BytesIO(body))
    return [
        {"page": number, "text": canonicalize(page.extract_text() or "")}
        for number, page in enumerate(reader.pages, 1)
    ]


def _extract_native_pages_pypdfium2(body: bytes) -> list[dict[str, Any]]:
    if pdfium is None:
        raise RuntimeError("pypdfium2 is not installed")
    doc = pdfium.PdfDocument(body)
    pages: list[dict[str, Any]] = []
    try:
        for index in range(len(doc)):
            page = doc[index]
            textpage = page.get_textpage()
            try:
                text = canonicalize(textpage.get_text_bounded() or "")
            finally:
                textpage.close()
                page.close()
            pages.append({"page": index + 1, "text": text})
    finally:
        doc.close()
    return pages


def _render_pdf_page_image(body: bytes, page_number: int) -> Any:
    if pdfium is not None:
        doc = pdfium.PdfDocument(body)
        try:
            page = doc[page_number - 1]
            bitmap = page.render(scale=OCR_RENDER_DPI / 72.0)
            try:
                return bitmap.to_pil()
            finally:
                bitmap.close()
                page.close()
        finally:
            doc.close()
    if convert_from_bytes is not None:
        images = convert_from_bytes(body, dpi=OCR_RENDER_DPI, first_page=page_number, last_page=page_number)
        if images:
            return images[0]
    raise RuntimeError("No PDF page renderer available (requires pypdfium2 or pdf2image)")


def _run_tesseract_ocr(image: Any) -> tuple[str, float]:
    if pytesseract is None or TesseractOutput is None:
        raise RuntimeError("pytesseract is required for OCR fallback")
    cmd = resolve_tesseract_cmd()
    if not cmd:
        raise RuntimeError("tesseract binary not found")
    pytesseract.pytesseract.tesseract_cmd = cmd
    data = pytesseract.image_to_data(image, output_type=TesseractOutput.DICT)

    lines: dict[tuple[int, int, int], list[str]] = {}
    confs: list[float] = []
    texts = data.get("text") or []
    raw_confs = data.get("conf") or []
    blocks = data.get("block_num") or [0] * len(texts)
    pars = data.get("par_num") or [0] * len(texts)
    line_nums = data.get("line_num") or [0] * len(texts)

    for word, conf_raw, block, par, line_num in zip(texts, raw_confs, blocks, pars, line_nums):
        token = str(word or "").strip()
        if not token:
            continue
        lines.setdefault((int(block), int(par), int(line_num)), []).append(token)
        try:
            conf_val = float(conf_raw)
        except (TypeError, ValueError):
            continue
        if conf_val >= 0:
            confs.append(conf_val)

    ordered = [" ".join(lines[key]) for key in sorted(lines)]
    text = canonicalize("\n".join(ordered))
    confidence = round(sum(confs) / (len(confs) * 100.0), 4) if confs else 0.0
    return text, max(0.0, min(1.0, confidence))


def extract_pdf(
    spec: SourceSpec,
    body: bytes,
    *,
    pdf_backend: str = "auto",
    ocr_fn: Optional[Callable[[Any], tuple[str, float]]] = None,
    render_page_fn: Optional[Callable[[bytes, int], Any]] = None,
) -> tuple[list[dict[str, Any]], str, list[str], int, dict[str, Any]]:
    """Extract PDF page text natively via pypdf or pypdfium2, with page-level OCR fallback."""
    challenge_reason = detect_html_error_or_challenge(body)
    if challenge_reason:
        raise RuntimeError(f"Expected PDF but received HTML response ({challenge_reason})")
    trimmed_body, pdf_offset = extract_pdf_bytes(body)
    if pdf_offset == -1:
        raise RuntimeError("Invalid or corrupted PDF: missing %PDF- header within first 1024 bytes")
    if pdf_offset > 0:
        body = trimmed_body

    try:
        if pdf_backend == "pypdf":
            raw_pages = _extract_native_pages_pypdf(body)
            backend_used = "pypdf"
        elif pdf_backend == "pypdfium2":
            raw_pages = _extract_native_pages_pypdfium2(body)
            backend_used = "pypdfium2"
        elif pdf_backend == "auto":
            if PdfReader is not None:
                try:
                    raw_pages = _extract_native_pages_pypdf(body)
                    backend_used = "pypdf"
                except Exception:
                    if pdfium is None:
                        raise
                    raw_pages = _extract_native_pages_pypdfium2(body)
                    backend_used = "pypdfium2"
            elif pdfium is not None:
                raw_pages = _extract_native_pages_pypdfium2(body)
                backend_used = "pypdfium2"
            else:
                raise RuntimeError("pypdf or pypdfium2 is required for PDF extraction")
        else:
            raise ValueError(f"Unsupported pdf_backend: {pdf_backend}")
    except ValueError:
        raise
    except Exception as exc:
        raise RuntimeError(f"Corrupted or truncated PDF could not be parsed ({exc})") from exc

    if not raw_pages:
        raise RuntimeError("PDF parsed with zero pages")
    eof_warning = None if (len(body) < 256 or b"%%EOF" in body[-4096:]) else "PDF trailer missing %%EOF marker (possibly truncated)"

    warnings: list[str] = [eof_warning] if eof_warning else []
    pages: list[dict[str, Any]] = []
    ocr_pages: list[int] = []
    low_confidence_pages: list[int] = []
    failed_pages: list[int] = []
    ocr_confidences: list[float] = []
    render_page = render_page_fn or _render_pdf_page_image
    run_ocr = ocr_fn or _run_tesseract_ocr

    for page_item in raw_pages:
        page_num = int(page_item["page"])
        native_text = str(page_item.get("text") or "")
        unusable, reason = is_unusable_page_text(native_text)
        if not unusable:
            pages.append({
                "page": page_num,
                "text": native_text,
                "extraction_method": "native",
                "ocr_applied": False,
                "ocr_confidence": None,
                "needs_manual_review": False,
                "warning": None,
            })
            continue

        ocr_pages.append(page_num)
        try:
            image = render_page(body, page_num)
            ocr_text, confidence = run_ocr(image)
            ocr_text = canonicalize(ocr_text)
            ocr_still_unusable, ocr_reason = is_unusable_page_text(ocr_text)
            ocr_confidences.append(confidence)
            if ocr_still_unusable:
                failed_pages.append(page_num)
                msg = f"page {page_num} OCR produced unusable text ({ocr_reason}; native reason: {reason}); manual review required"
                warnings.append(msg)
                pages.append({
                    "page": page_num,
                    "text": ocr_text or native_text,
                    "extraction_method": "ocr",
                    "ocr_applied": True,
                    "ocr_confidence": confidence,
                    "needs_manual_review": True,
                    "warning": msg,
                })
            elif confidence < OCR_MIN_CONFIDENCE:
                low_confidence_pages.append(page_num)
                msg = f"page {page_num} OCR confidence {confidence:.2f} below {OCR_MIN_CONFIDENCE:.2f}; manual review required"
                warnings.append(msg)
                pages.append({
                    "page": page_num,
                    "text": ocr_text,
                    "extraction_method": "ocr",
                    "ocr_applied": True,
                    "ocr_confidence": confidence,
                    "needs_manual_review": True,
                    "warning": msg,
                })
            else:
                pages.append({
                    "page": page_num,
                    "text": ocr_text,
                    "extraction_method": "ocr",
                    "ocr_applied": True,
                    "ocr_confidence": confidence,
                    "needs_manual_review": False,
                    "warning": None,
                })
        except Exception as exc:  # noqa: BLE001
            failed_pages.append(page_num)
            msg = f"page {page_num} OCR failed ({exc}; native reason: {reason}); manual review required"
            warnings.append(msg)
            pages.append({
                "page": page_num,
                "text": native_text,
                "extraction_method": "ocr_failed",
                "ocr_applied": True,
                "ocr_confidence": 0.0,
                "needs_manual_review": True,
                "warning": msg,
            })

    if not ocr_pages:
        ocr_status = "native_complete"
    elif failed_pages:
        ocr_status = "ocr_failed"
    elif low_confidence_pages:
        ocr_status = "ocr_low_confidence"
    else:
        ocr_status = "ocr_applied"

    needs_manual_review = ocr_status in {"ocr_low_confidence", "ocr_failed"}
    avg_conf = round(sum(ocr_confidences) / len(ocr_confidences), 4) if ocr_confidences else None
    canonical = "\n\n".join(f"[Page {item['page']}]\n{item['text']}" for item in pages if item["text"])
    ocr_meta = {
        "backend": backend_used,
        "ocr_status": ocr_status,
        "needs_manual_review": needs_manual_review,
        "ocr_pages": ocr_pages,
        "low_confidence_pages": low_confidence_pages,
        "failed_pages": failed_pages,
        "average_ocr_confidence": avg_conf,
    }
    return pages, canonical, warnings, len(pages), ocr_meta


def _extract_cybercrime_angular_faqs(spec: SourceSpec, raw_html: str) -> Optional[str]:
    """Extract official portal FAQs from cybercrime.gov.in Angular bundle if static shell is empty."""
    m_js = re.search(r'src=["\'](main[^"\']+\.js)["\']', raw_html)
    if not m_js:
        return None
    bundle_url = urljoin(spec.source_url, m_js.group(1))
    try:
        js_bytes, _, _, _ = request_bytes(bundle_url, referer=spec.source_url, retries=2, timeout=25)
    except Exception:
        return None
    js_text = js_bytes.decode("utf-8", "replace")
    m_faq = re.search(r"faqs\s*=\s*(\[\{.*?\}\])\s*(?:;|,[a-zA-Z_$]|$|\})", js_text)
    if not m_faq:
        return None
    arr_str = m_faq.group(1)
    pairs = re.findall(r'question:\s*"((?:[^"\\]|\\.)*)"\s*,\s*answer:\s*"((?:[^"\\]|\\.)*)"', arr_str)
    if not pairs:
        return None
    lines = ["## National Cyber Crime Reporting Portal (NCRP) Official FAQs"]
    for q_raw, a_raw in pairs:
        try:
            q_txt = json.loads(f'"{q_raw}"')
        except Exception:
            q_txt = q_raw
        try:
            a_txt = json.loads(f'"{a_raw}"')
        except Exception:
            a_txt = a_raw
        lines.append(f"## {q_txt.strip()}")
        lines.append(a_txt.strip())
    return canonicalize("\n".join(lines))


def extract_html(spec: SourceSpec, body: bytes) -> tuple[list[dict[str, Any]], str, list[str], int, dict[str, Any]]:
    if BeautifulSoup is None:
        raise RuntimeError("beautifulsoup4 is required for HTML extraction")
    raw_html = body.decode("utf-8", "replace")
    challenge = detect_html_error_or_challenge(body)
    if challenge:
        raise RuntimeError(f"HTML error or anti-bot page returned ({challenge})")

    soup = BeautifulSoup(body, "html.parser")
    has_frameset = soup.find("frameset") is not None
    has_spa_shell = soup.find("app-root") is not None or soup.find(id="__next") is not None
    page_title = " ".join(soup.title.get_text(" ", strip=True).split()) if soup.title else ""
    meta_desc_tag = soup.find("meta", attrs={"name": re.compile(r"^description$", re.I)})
    meta_desc = " ".join(str(meta_desc_tag.get("content") or "").split()) if meta_desc_tag else ""

    for element in soup(["script", "style", "nav", "footer", "header", "noscript", "svg"]):
        element.decompose()
    for form_el in list(soup.find_all("form")):
        # JSP/ASP portals often wrap the entire page body inside a top-level <form>; keep content-bearing forms.
        form_text = " ".join(form_el.get_text(" ", strip=True).split())
        if len(form_text) < 400 and form_el.find(["main", "article", "h1", "h2", "table"]) is None:
            form_el.decompose()
    root = soup.find("main") or soup.find("article") or soup.body or soup
    lines: list[str] = []
    if page_title:
        lines.append(f"## {page_title}")
    if meta_desc:
        lines.append(meta_desc)
    for element in root.find_all(["h1", "h2", "h3", "h4", "p", "li", "td", "th", "dt", "dd", "blockquote", "summary"]):
        value = " ".join(element.get_text(" ", strip=True).split())
        if not value:
            continue
        if element.name in {"h1", "h2", "h3", "h4", "dt"}:
            heading_marker = f"## {value}"
            if heading_marker not in lines:
                lines.append(heading_marker)
        elif value not in lines:
            lines.append(value)
    if len(lines) <= 2:
        fallback_txt = " ".join(root.get_text(" ", strip=True).split())
        if fallback_txt:
            lines.append(fallback_txt)

    canonical = canonicalize("\n".join(lines))
    warnings: list[str] = []

    if spec.resolver == "cybercrime-angular-faqs" or ("cybercrime.gov.in" in spec.source_url and len(canonical) < 200 and has_spa_shell):
        faq_text = _extract_cybercrime_angular_faqs(spec, raw_html)
        if faq_text and len(faq_text) > len(canonical):
            canonical = faq_text

    if len(canonical) < 80:
        if has_frameset:
            warnings.append("HTML frameset shell detected with minimal direct text")
        elif has_spa_shell:
            warnings.append("empty SPA HTML shell detected; static HTML contains minimal text")

    pages = [{"page": None, "text": canonical, "extraction_method": "html", "ocr_applied": False, "ocr_confidence": None, "needs_manual_review": False, "warning": None}]
    ocr_meta = {"backend": "beautifulsoup4", "ocr_status": "not_required", "needs_manual_review": False, "ocr_pages": [], "low_confidence_pages": [], "failed_pages": [], "average_ocr_confidence": None}
    return pages, canonical, warnings, 0, ocr_meta


def extract_markdown(spec: SourceSpec, text: str) -> tuple[list[dict[str, Any]], str, list[str], int, dict[str, Any]]:
    canonical = canonicalize(text)
    pages = [{"page": None, "text": canonical, "extraction_method": "markdown", "ocr_applied": False, "ocr_confidence": None, "needs_manual_review": False, "warning": None}]
    ocr_meta = {"backend": "markdown", "ocr_status": "not_required", "needs_manual_review": False, "ocr_pages": [], "low_confidence_pages": [], "failed_pages": [], "average_ocr_confidence": None}
    return pages, canonical, [], 0, ocr_meta


def _normalize_indian_date(day_str: str, month_str: str, year_str: str) -> Optional[str]:
    month = _MONTHS.get(month_str.strip().lower())
    if not month:
        return None
    try:
        return date(int(year_str), month, int(day_str)).isoformat()
    except ValueError:
        return None


def _expand_provision_numbers(fragment: str) -> list[str]:
    numbers: list[str] = []
    cleaned = fragment.replace(" and ", ", ").replace("&", ",")
    for part in cleaned.split(","):
        token = part.strip().rstrip(".")
        if not token:
            continue
        range_match = re.match(r"^(\d{1,3})\s*(?:to|-|–)\s*(\d{1,3})$", token, re.I)
        if range_match:
            start, end = int(range_match.group(1)), int(range_match.group(2))
            if 0 < end - start <= 200:
                numbers.extend(str(n) for n in range(start, end + 1))
                continue
        single_match = re.search(r"(\d{1,3}[A-Za-z]?)$", token)
        if single_match:
            numbers.append(single_match.group(1))
    return list(dict.fromkeys(numbers))


def _add_months(base_date: date, months: int) -> date:
    total_months = (base_date.month - 1) + months
    year = base_date.year + total_months // 12
    month = (total_months % 12) + 1
    day = min(base_date.day, [31, 29 if (year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)) else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1])
    return date(year, month, day)


def parse_commencement_schedule(text: str) -> list[dict[str, Any]]:
    """Extract section/rule commencement dates and notification numbers from Gazette text."""
    canonical = canonicalize(text)
    flat = re.sub(r"\s+", " ", canonical)
    notif_match = re.search(r"\b((?:S\.O\.|G\.S\.R\.)\s*[0-9]+(?:\s*\(E\))?)", flat)
    notification_number = notif_match.group(1) if notif_match else None

    schedule: list[dict[str, Any]] = []
    clause_pattern = re.compile(
        r"(?:(sections?|rules?)\s+([0-9A-Za-z,\s\-–toand()]+?))\s+"
        r"(?:shall\s+come\s+into\s+force|comes?\s+into\s+force)\s+on\s+"
        r"(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+(?:day\s+of\s+)?([A-Za-z]+),?\s+(\d{4})",
        re.I,
    )
    for match in clause_pattern.finditer(flat):
        kind_raw, numbers_raw, day_str, month_str, year_str = match.groups()
        iso_date = _normalize_indian_date(day_str, month_str, year_str)
        if not iso_date:
            continue
        prov_type = "rule" if kind_raw.lower().startswith("rule") else "section"
        for number in _expand_provision_numbers(numbers_raw):
            schedule.append({
                "provision_type": prov_type,
                "provision_number": number,
                "effective_from": iso_date,
                "commencement_notification": notification_number,
            })

    # Support relative Gazette commencement clauses (e.g., G.S.R. 843(E): 1 year / 18 months from Gazette date)
    pub_match = re.search(
        r"(?:New Delhi,?\s+(?:the\s+)?|dated\s+(?:the\s+)?)(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+),?\s+(\d{4})",
        flat,
        re.I,
    )
    if pub_match:
        pub_iso = _normalize_indian_date(pub_match.group(1), pub_match.group(2), pub_match.group(3))
        if pub_iso:
            pub_date = date.fromisoformat(pub_iso)
            rel_patterns = [
                (r"the\s+date\s+of\s+publication\s+of\s+this\s+notification\s+in\s+the\s+Official\s+Gazette\s+as\s+the\s+date\s+on\s+which\s+the\s+provisions?\s+of\s+(.+?)\s+(?:of\s+the\s+said\s+Act\s+)?shall\s+come\s+into\s+force", 0),
                (r"one\s+year\s+from\s+the\s+date\s+of\s+publication\s+of\s+this\s+(?:gazette|notification)[^.;]*?\s+on\s+which\s+the\s+provisions?\s+of\s+(.+?)\s+(?:of\s+the\s+said\s+Act\s+)?shall\s+come\s+into\s+force", 12),
                (r"eighteen\s+months\s+from\s+the\s+date\s+of\s+publication\s+of\s+this\s+(?:gazette|notification)[^.;]*?\s+on\s+which\s+the\s+provisions?\s+of\s+(.+?)\s+(?:of\s+the\s+said\s+Act\s+)?shall\s+come\s+into\s+force", 18),
            ]
            seen_rel: set[tuple[str, str]] = {(s["provision_number"], s["effective_from"]) for s in schedule}
            for pat, months_offset in rel_patterns:
                for m in re.finditer(pat, flat, re.I):
                    eff_iso = _add_months(pub_date, months_offset).isoformat()
                    clause_text = m.group(1)
                    for sec_num in re.findall(r"\b(\d{1,3})\b", clause_text):
                        if int(sec_num) > 200 or (sec_num, eff_iso) in seen_rel:
                            continue
                        seen_rel.add((sec_num, eff_iso))
                        schedule.append({
                            "provision_type": "section",
                            "provision_number": sec_num,
                            "effective_from": eff_iso,
                            "commencement_notification": notification_number,
                            "relative_offset_months": months_offset,
                        })
    return schedule


def resolve_provision_commencement(
    spec: SourceSpec,
    provision_type: str,
    provision_number: str,
    subsection_number: Optional[str] = None,
    clause_number: Optional[str] = None,
) -> tuple[Optional[str], Optional[str], str, Optional[str]]:
    """Resolve effective_from/to and commencement_status without inferring from publication_date."""
    candidate_types = [provision_type]
    if provision_type == "subsection":
        candidate_types.append("section")
    elif provision_type == "sub_rule":
        candidate_types.append("rule")
    elif provision_type == "clause":
        candidate_types.extend(["subsection", "section", "rule"])

    best: Optional[ProvisionOverride] = None
    best_rank = -1
    for override in spec.provision_overrides:
        if override.provision_type not in candidate_types:
            continue
        if override.provision_number.casefold() != provision_number.casefold():
            continue
        if override.subsection_number is not None and override.subsection_number != subsection_number:
            continue
        if override.clause_number is not None and override.clause_number != clause_number:
            continue
        rank = 0
        if override.clause_number is not None:
            rank += 10
        if override.subsection_number is not None:
            rank += 4
        if override.provision_type == provision_type:
            rank += 2
        if rank > best_rank:
            best = override
            best_rank = rank

    if best is not None:
        return (
            best.effective_from,
            best.effective_to,
            best.commencement_status,
            best.commencement_notification or spec.notification_number,
        )

    if spec.commencement_status == "partially_commenced":
        default_unlisted = str(spec.metadata.get("unlisted_provisions_commencement_status") or "future_commencement")
        return None, None, default_unlisted, None

    return spec.effective_from, spec.effective_to, spec.commencement_status, spec.notification_number


def _make_provision_key(
    act_key: str,
    provision_type: str,
    provision_number: str,
    subsection_number: Optional[str] = None,
    clause_number: Optional[str] = None,
) -> str:
    return f"{act_key}:{provision_type}:{provision_number}:{subsection_number or ''}:{clause_number or ''}"


def parse_legal_provisions(
    spec: SourceSpec,
    pages: list[dict[str, Any]],
    *,
    source_url: Optional[str] = None,
) -> list[ProvisionRecord]:
    """Parse statutory sections, rules, subsections, clauses, provisos, and explanations."""
    if spec.document_type not in STATUTORY_DOCUMENT_TYPES:
        return []

    resolved_url = source_url or spec.canonical_url or spec.source_url
    default_top_type = "rule" if spec.document_type in {"rule", "corrigendum"} else (
        "direction" if spec.document_type == "direction" else "section"
    )
    default_sub_type = "sub_rule" if default_top_type == "rule" else "subsection"

    chapter_re = re.compile(r"^(?:CHAPTER|PART)\s+([0-9IVXLC]+[A-Za-z]?)\b(.*)$", re.I)
    schedule_re = re.compile(r"^(?:THE\s+)?(?:(FIRST|SECOND|THIRD|FOURTH|[0-9IVX]+)\s+)?SCHEDULE\b(.*)$", re.I)
    amendment_line_re = re.compile(
        r"^(?:[0-9]+\.\s+(?:Subs\.|Ins\.|Omitted|Added|Substituted|Inserted|The words|Words|Renumbered)|\[(?:Subs\.|Ins\.|Omitted))",
        re.I,
    )
    top_dash_re = re.compile(
        r"^(?:(?:Section|Rule)\s+)?([0-9]{1,3}[A-Za-z]?)\.\s+(.+?)\s*(?:\.—|\.—|—|―|\.-|:-)\s*(.*)$"
    )
    top_sub_re = re.compile(r"^(?:(?:Section|Rule)\s+)?([0-9]{1,3}[A-Za-z]?)\.\s+(\([0-9]+[A-Za-z]?\)\s+.*)$")
    top_plain_re = re.compile(
        r"^([0-9]{1,3}[A-Za-z]?)\.\s+((?:[A-Z\"“']|Nothing\b|Whoever\b|Where\b|No\b|Every\b|In\s+(?:this|all|every|cases)\b|A\s+|Any\s+|If\s+|The\s+|When\s+|Notwithstanding\b|Subject\b|Save\b|All\s+|For\s+|Such\b).{15,})$"
    )
    direction_re = re.compile(r"^\(([ivxlc]+)\)\s+(.+)$", re.I)
    subsection_re = re.compile(r"^\(([0-9]{1,2}[A-Za-z]?)\)\s*(.*)$")
    clause_re = re.compile(r"^\(([a-z]{1,3}|[ivxlc]{1,5})\)\s*(.*)$")
    proviso_re = re.compile(r"^(Provided\s+(?:further\s+|also\s+)?that\b.*)$", re.I)
    explanation_re = re.compile(r"^(Explanation(?:\s+[0-9]+)?(?:\s*\([^)]+\))?\.?(?:—|―|:|-|\s)+.*)$", re.I)
    illustration_re = re.compile(r"^(Illustration(?:s)?\.?(?:—|―|:|-|\s)+.*)$", re.I)

    drafts: list[dict[str, Any]] = []
    current_chapter: Optional[str] = None
    active_top: Optional[dict[str, Any]] = None
    active_sub: Optional[dict[str, Any]] = None
    active_block: Optional[str] = None  # "proviso" | "explanation" | "illustration" | None
    last_top_base = 0

    def _base_num(raw_num: str) -> Optional[int]:
        m_num = re.match(r"^(\d+)", raw_num or "")
        return int(m_num.group(1)) if m_num else None

    def open_draft(
        *,
        provision_type: str,
        provision_number: str,
        subsection_number: Optional[str],
        clause_number: Optional[str],
        parent_key: Optional[str],
        heading: Optional[str],
        initial_text: str,
        page_num: Optional[int],
    ) -> dict[str, Any]:
        pkey = _make_provision_key(spec.key, provision_type, provision_number, subsection_number, clause_number)
        draft = {
            "provision_key": pkey,
            "provision_type": provision_type,
            "provision_number": provision_number,
            "subsection_number": subsection_number,
            "clause_number": clause_number,
            "parent_provision_key": parent_key,
            "chapter_number": current_chapter,
            "heading": heading[:240] if heading else None,
            "lines": [initial_text] if initial_text else [],
            "proviso_lines": [],
            "explanation_lines": [],
            "illustration_lines": [],
            "amendment_lines": [],
            "page_start": page_num,
            "page_end": page_num,
        }
        drafts.append(draft)
        return draft

    def extend_page(draft: Optional[dict[str, Any]], page_num: Optional[int]) -> None:
        if draft is None or page_num is None:
            return
        if draft["page_start"] is None:
            draft["page_start"] = page_num
        draft["page_end"] = page_num

    def append_to_block(target: dict[str, Any], text_line: str, block_name: Optional[str]) -> None:
        if block_name == "proviso":
            target["proviso_lines"].append(text_line)
        elif block_name == "explanation":
            target["explanation_lines"].append(text_line)
        elif block_name == "illustration":
            target["illustration_lines"].append(text_line)
        else:
            target["lines"].append(text_line)

    for page in pages:
        page_num = page.get("page")
        for raw_line in str(page.get("text") or "").splitlines():
            line = raw_line.strip()
            if not line:
                continue

            chap_match = chapter_re.match(line)
            if chap_match:
                suffix = chap_match.group(2).strip(" .—:-")
                current_chapter = f"Chapter {chap_match.group(1)}" + (f" — {suffix}" if suffix else "")
                active_block = None
                continue

            if amendment_line_re.match(line) and active_top is not None:
                active_top["amendment_lines"].append(line)
                extend_page(active_top, page_num)
                continue

            sched_match = schedule_re.match(line)
            if sched_match and line.isupper():
                sched_num = (sched_match.group(1) or "1").strip()
                active_top = open_draft(
                    provision_type="schedule",
                    provision_number=sched_num,
                    subsection_number=None,
                    clause_number=None,
                    parent_key=None,
                    heading=line,
                    initial_text=line,
                    page_num=page_num,
                )
                active_sub = None
                active_block = None
                continue

            dash_match = top_dash_re.match(line)
            sub_head_match = top_sub_re.match(line) if not dash_match else None
            plain_match = None
            if not dash_match and not sub_head_match and current_chapter is not None:
                cand_plain = top_plain_re.match(line)
                if cand_plain:
                    cand_base = _base_num(cand_plain.group(1))
                    if cand_base is not None and (
                        (last_top_base == 0 and cand_base <= 600)
                        or (last_top_base > 0 and 0 <= (cand_base - last_top_base) <= 25 and not (cand_base == last_top_base and cand_plain.group(1).isdigit()))
                    ):
                        plain_match = cand_plain
            dir_match = direction_re.match(line) if (not dash_match and not sub_head_match and not plain_match and spec.document_type == "direction") else None

            if dash_match or sub_head_match or plain_match or dir_match:
                active_block = None
                active_sub = None
                if dash_match:
                    p_num, heading, body_rest = dash_match.group(1), dash_match.group(2).strip(" ."), dash_match.group(3).strip()
                    p_type = default_top_type
                    b_val = _base_num(p_num)
                    if b_val is not None:
                        last_top_base = b_val
                elif sub_head_match:
                    p_num, heading, body_rest = sub_head_match.group(1), None, sub_head_match.group(2).strip()
                    p_type = default_top_type
                    b_val = _base_num(p_num)
                    if b_val is not None:
                        last_top_base = b_val
                elif plain_match:
                    p_num, heading, body_rest = plain_match.group(1), None, plain_match.group(2).strip()
                    p_type = default_top_type
                    b_val = _base_num(p_num)
                    if b_val is not None:
                        last_top_base = b_val
                else:
                    p_num, body_rest = dir_match.group(1), dir_match.group(2).strip()
                    heading = body_rest[:120]
                    p_type = "direction"

                inline_sub = subsection_re.match(body_rest) if body_rest else None
                active_top = open_draft(
                    provision_type=p_type,
                    provision_number=p_num,
                    subsection_number=None,
                    clause_number=None,
                    parent_key=None,
                    heading=heading,
                    initial_text=f"{p_num}. {heading + '— ' if heading else ''}{body_rest}".strip(),
                    page_num=page_num,
                )
                if inline_sub:
                    sub_num, sub_rest = inline_sub.group(1), inline_sub.group(2).strip()
                    active_sub = open_draft(
                        provision_type=default_sub_type,
                        provision_number=p_num,
                        subsection_number=sub_num,
                        clause_number=None,
                        parent_key=active_top["provision_key"],
                        heading=heading,
                        initial_text=f"({sub_num}) {sub_rest}".strip(),
                        page_num=page_num,
                    )
                continue

            if active_top is None:
                continue

            extend_page(active_top, page_num)

            prov_match = proviso_re.match(line)
            if prov_match:
                active_block = "proviso"
                append_to_block(active_top, line, "proviso")
                if active_sub is not None:
                    extend_page(active_sub, page_num)
                    append_to_block(active_sub, line, "proviso")
                continue

            expl_match = explanation_re.match(line)
            if expl_match:
                active_block = "explanation"
                append_to_block(active_top, line, "explanation")
                if active_sub is not None:
                    extend_page(active_sub, page_num)
                    append_to_block(active_sub, line, "explanation")
                continue

            ill_match = illustration_re.match(line)
            if ill_match:
                active_block = "illustration"
                append_to_block(active_top, line, "illustration")
                if active_sub is not None:
                    extend_page(active_sub, page_num)
                    append_to_block(active_sub, line, "illustration")
                continue

            sub_match = subsection_re.match(line)
            if sub_match:
                active_block = None
                sub_num, sub_rest = sub_match.group(1), sub_match.group(2).strip()
                active_top["lines"].append(line)
                active_sub = open_draft(
                    provision_type=default_sub_type,
                    provision_number=active_top["provision_number"],
                    subsection_number=sub_num,
                    clause_number=None,
                    parent_key=active_top["provision_key"],
                    heading=active_top["heading"],
                    initial_text=f"({sub_num}) {sub_rest}".strip(),
                    page_num=page_num,
                )
                continue

            clause_match = clause_re.match(line)
            if clause_match and active_block is None:
                c_num, c_rest = clause_match.group(1), clause_match.group(2).strip()
                append_to_block(active_top, line, None)
                if active_sub is not None:
                    extend_page(active_sub, page_num)
                    append_to_block(active_sub, line, None)
                    open_draft(
                        provision_type="clause",
                        provision_number=active_top["provision_number"],
                        subsection_number=active_sub["subsection_number"],
                        clause_number=c_num,
                        parent_key=active_sub["provision_key"],
                        heading=active_top["heading"],
                        initial_text=f"({c_num}) {c_rest}".strip(),
                        page_num=page_num,
                    )
                else:
                    open_draft(
                        provision_type="clause",
                        provision_number=active_top["provision_number"],
                        subsection_number=None,
                        clause_number=c_num,
                        parent_key=active_top["provision_key"],
                        heading=active_top["heading"],
                        initial_text=f"({c_num}) {c_rest}".strip(),
                        page_num=page_num,
                    )
                continue

            append_to_block(active_top, line, active_block)
            if active_sub is not None:
                extend_page(active_sub, page_num)
                append_to_block(active_sub, line, active_block)

    records: list[ProvisionRecord] = []
    seen_keys: dict[str, int] = {}
    for draft in drafts:
        pkey = draft["provision_key"]
        if pkey in seen_keys:
            seen_keys[pkey] += 1
            pkey = f"{pkey}#dup{seen_keys[pkey]}"
        else:
            seen_keys[pkey] = 1

        provision_text = canonicalize("\n".join(draft["lines"])) or (draft["heading"] or draft["provision_number"])
        proviso_text = canonicalize("\n".join(draft["proviso_lines"])) or None
        explanation_text = canonicalize("\n".join(draft["explanation_lines"])) or None
        illustration_text = canonicalize("\n".join(draft["illustration_lines"])) or None
        amendment_notes = canonicalize("\n".join(draft["amendment_lines"])) or None

        eff_from, eff_to, comm_status, comm_notif = resolve_provision_commencement(
            spec,
            draft["provision_type"],
            draft["provision_number"],
            draft["subsection_number"],
            draft["clause_number"],
        )

        hash_payload = json.dumps(
            {
                "act_key": spec.key,
                "provision_type": draft["provision_type"],
                "provision_number": draft["provision_number"],
                "subsection_number": draft["subsection_number"],
                "clause_number": draft["clause_number"],
                "heading": draft["heading"],
                "provision_text": provision_text,
                "proviso_text": proviso_text,
                "explanation_text": explanation_text,
                "illustration_text": illustration_text,
                "effective_from": eff_from,
                "effective_to": eff_to,
                "commencement_status": comm_status,
            },
            sort_keys=True,
            ensure_ascii=False,
        )
        records.append(ProvisionRecord(
            provision_key=pkey,
            act_key=spec.key,
            provision_type=draft["provision_type"],
            provision_number=draft["provision_number"],
            subsection_number=draft["subsection_number"],
            clause_number=draft["clause_number"],
            parent_provision_key=draft["parent_provision_key"],
            chapter_number=draft["chapter_number"],
            heading=draft["heading"],
            provision_text=provision_text,
            proviso_text=proviso_text,
            explanation_text=explanation_text,
            illustration_text=illustration_text,
            amendment_notes=amendment_notes,
            jurisdiction=spec.jurisdiction,
            source_url=resolved_url,
            page_start=draft["page_start"],
            page_end=draft["page_end"],
            publication_date=spec.publication_date,
            effective_from=eff_from,
            effective_to=eff_to,
            commencement_status=comm_status,
            commencement_notification=comm_notif,
            version=spec.version or "1",
            content_hash=sha256_text(hash_payload),
            metadata={
                "has_proviso": bool(proviso_text),
                "has_explanation": bool(explanation_text),
                "has_illustration": bool(illustration_text),
                "source_tier": spec.source_tier,
                "audience_scope": spec.audience_scope,
            },
        ))
    return records


def _word_count(text: str) -> int:
    return len(re.findall(r"\S+", text))


def _split_oversized_text(text: str, max_tokens: int = MAX_CHUNK_TOKENS, overlap: int = OVERLAP_TOKENS) -> list[str]:
    words = re.findall(r"\S+", text)
    if len(words) <= max_tokens:
        return [canonicalize(text)] if text.strip() else []
    sentences = [seg.strip() for seg in re.split(r"(?<=[.;?!])\s+", text.strip()) if seg.strip()]
    if len(sentences) <= 1:
        segments: list[str] = []
        start = 0
        while start < len(words):
            end = min(len(words), start + max_tokens)
            segments.append(canonicalize(" ".join(words[start:end])))
            if end >= len(words):
                break
            start = max(start + 1, end - overlap)
        return segments

    chunks: list[str] = []
    current: list[str] = []
    current_words = 0
    for sentence in sentences:
        s_words = _word_count(sentence)
        if s_words > max_tokens:
            if current:
                chunks.append(canonicalize(" ".join(current)))
                current = []
                current_words = 0
            chunks.extend(_split_oversized_text(sentence, max_tokens=max_tokens, overlap=overlap))
            continue
        if current and current_words + s_words > max_tokens:
            joined = canonicalize(" ".join(current))
            chunks.append(joined)
            tail_words = re.findall(r"\S+", joined)[-overlap:] if overlap > 0 else []
            current = [" ".join(tail_words), sentence] if tail_words else [sentence]
            current_words = _word_count(" ".join(current))
        else:
            current.append(sentence)
            current_words += s_words
    if current:
        chunks.append(canonicalize(" ".join(current)))
    return chunks


def _page_ocr_stats(pages: list[dict[str, Any]], page_start: Optional[int], page_end: Optional[int], default_review: bool) -> tuple[Optional[float], bool]:
    matching = [
        p for p in pages
        if p.get("page") is not None
        and page_start is not None
        and page_end is not None
        and page_start <= int(p["page"]) <= page_end
    ]
    if not matching:
        return None, default_review
    ocr_confs = [float(p["ocr_confidence"]) for p in matching if p.get("ocr_applied") and p.get("ocr_confidence") is not None]
    needs_review = default_review or any(bool(p.get("needs_manual_review")) for p in matching)
    return (min(ocr_confs) if ocr_confs else None), needs_review


def _format_ref(provision_type: str, number: str) -> str:
    label_map = {
        "section": "Section",
        "subsection": "Section",
        "clause": "Section",
        "rule": "Rule",
        "sub_rule": "Rule",
        "schedule": "Schedule",
        "direction": "Direction",
        "article": "Article",
        "order": "Order",
    }
    return f"{label_map.get(provision_type, provision_type.title())} {number}"


def _build_chunk_record(
    spec: SourceSpec,
    *,
    index: int,
    content: str,
    source_checksum: str,
    section_ref: Optional[str],
    subsection_ref: Optional[str],
    clause_ref: Optional[str],
    chapter_ref: Optional[str],
    heading: Optional[str],
    page_start: Optional[int],
    page_end: Optional[int],
    provision_key: Optional[str],
    has_proviso: bool,
    has_explanation: bool,
    ocr_confidence: Optional[float],
    needs_manual_review: bool,
    effective_from: Optional[str],
    effective_to: Optional[str],
    commencement_status: str,
    source_url: str,
) -> ChunkRecord:
    clean_content = canonicalize(content)
    content_hash = sha256_text(clean_content)
    raw_id = f"{spec.key}:{CHUNKING_VERSION}:{provision_key or index}:{index}:{content_hash}"
    chunk_id = f"zk_{hashlib.sha256(raw_id.encode('utf-8')).hexdigest()[:28]}"
    return ChunkRecord(
        chunk_id=chunk_id,
        chunk_index=index,
        content=clean_content,
        content_hash=content_hash,
        token_count=_word_count(clean_content),
        section_ref=section_ref,
        subsection_ref=subsection_ref,
        clause_ref=clause_ref,
        chapter_ref=chapter_ref,
        heading=heading,
        page_start=page_start,
        page_end=page_end,
        source_url=source_url,
        document_version=spec.version,
        provision_key=provision_key,
        has_proviso=has_proviso,
        has_explanation=has_explanation,
        ocr_confidence=ocr_confidence,
        needs_manual_review=needs_manual_review,
        metadata={
            "source_checksum": source_checksum,
            "chunking_version": CHUNKING_VERSION,
            "source_tier": spec.source_tier,
            "audience_scope": spec.audience_scope,
            "effective_from": effective_from,
            "effective_to": effective_to,
            "commencement_status": commencement_status,
            "provision_key": provision_key,
        },
    )


def _assemble_provision_units(root: ProvisionRecord, children: list[ProvisionRecord]) -> list[dict[str, Any]]:
    units: list[dict[str, Any]] = []
    if not children:
        parts = [root.provision_text]
        if root.proviso_text:
            parts.append(root.proviso_text)
        if root.explanation_text:
            parts.append(root.explanation_text)
        if root.illustration_text:
            parts.append(root.illustration_text)
        units.append({
            "text": "\n".join(parts),
            "provision_key": root.provision_key,
            "subsection_ref": None,
            "clause_ref": None,
            "has_proviso": bool(root.proviso_text),
            "has_explanation": bool(root.explanation_text),
            "page_start": root.page_start,
            "page_end": root.page_end,
            "effective_from": root.effective_from,
            "effective_to": root.effective_to,
            "commencement_status": root.commencement_status,
        })
        return units

    first_child_marker = children[0].provision_text.splitlines()[0].strip() if children[0].provision_text else ""
    preamble_lines: list[str] = []
    for line in root.provision_text.splitlines():
        if first_child_marker and line.strip() == first_child_marker:
            break
        preamble_lines.append(line)
    preamble = "\n".join(preamble_lines).strip()
    if preamble and not children[0].provision_text.startswith(preamble):
        units.append({
            "text": preamble,
            "provision_key": root.provision_key,
            "subsection_ref": None,
            "clause_ref": None,
            "has_proviso": False,
            "has_explanation": False,
            "page_start": root.page_start,
            "page_end": children[0].page_start or root.page_start,
            "effective_from": root.effective_from,
            "effective_to": root.effective_to,
            "commencement_status": root.commencement_status,
        })

    for child in children:
        parts = [child.provision_text]
        if child.proviso_text:
            parts.append(child.proviso_text)
        if child.explanation_text:
            parts.append(child.explanation_text)
        if child.illustration_text:
            parts.append(child.illustration_text)
        units.append({
            "text": "\n".join(parts),
            "provision_key": child.provision_key,
            "subsection_ref": f"({child.subsection_number})" if child.subsection_number else None,
            "clause_ref": f"({child.clause_number})" if child.clause_number else None,
            "has_proviso": bool(child.proviso_text),
            "has_explanation": bool(child.explanation_text),
            "page_start": child.page_start,
            "page_end": child.page_end,
            "effective_from": child.effective_from,
            "effective_to": child.effective_to,
            "commencement_status": child.commencement_status,
        })
    return units


def build_chunks(
    spec: SourceSpec,
    pages: list[dict[str, Any]],
    source_checksum: str,
    provisions: Optional[list[ProvisionRecord]] = None,
    ocr_meta: Optional[dict[str, Any]] = None,
) -> list[ChunkRecord]:
    """Build legal-aware chunks keeping complete sections/provisos/explanations intact."""
    resolved_url = spec.canonical_url or spec.source_url
    default_review = bool((ocr_meta or {}).get("needs_manual_review")) or spec.review_status == "needs_manual_review"
    chunks: list[ChunkRecord] = []
    index = 0

    if provisions:
        top_roots = [p for p in provisions if p.parent_provision_key is None]
        children_by_parent: dict[str, list[ProvisionRecord]] = {}
        for item in provisions:
            if item.parent_provision_key:
                children_by_parent.setdefault(item.parent_provision_key, []).append(item)

        for root in top_roots:
            children = children_by_parent.get(root.provision_key, [])
            section_ref = _format_ref(root.provision_type, root.provision_number)
            full_parts = [root.provision_text]
            if root.proviso_text and not children:
                full_parts.append(root.proviso_text)
            if root.explanation_text and not children:
                full_parts.append(root.explanation_text)
            if root.illustration_text and not children:
                full_parts.append(root.illustration_text)
            # If children exist, check whether root.provision_text already includes them or root proviso/explanation holds extra text
            if children:
                child_provisos = "\n".join(c.proviso_text for c in children if c.proviso_text)
                child_explanations = "\n".join(c.explanation_text for c in children if c.explanation_text)
                if root.proviso_text and root.proviso_text not in child_provisos:
                    full_parts.append(root.proviso_text)
                if root.explanation_text and root.explanation_text not in child_explanations:
                    full_parts.append(root.explanation_text)
                if root.illustration_text:
                    full_parts.append(root.illustration_text)

            combined_text = canonicalize("\n".join(full_parts))
            ocr_conf, needs_review = _page_ocr_stats(pages, root.page_start, root.page_end, default_review)
            if _word_count(combined_text) <= MAX_CHUNK_TOKENS:
                chunks.append(_build_chunk_record(
                    spec,
                    index=index,
                    content=combined_text,
                    source_checksum=source_checksum,
                    section_ref=section_ref,
                    subsection_ref=None,
                    clause_ref=None,
                    chapter_ref=root.chapter_number,
                    heading=root.heading,
                    page_start=root.page_start,
                    page_end=root.page_end,
                    provision_key=root.provision_key,
                    has_proviso=bool(root.proviso_text or any(c.proviso_text for c in children)),
                    has_explanation=bool(root.explanation_text or any(c.explanation_text for c in children)),
                    ocr_confidence=ocr_conf,
                    needs_manual_review=needs_review,
                    effective_from=root.effective_from,
                    effective_to=root.effective_to,
                    commencement_status=root.commencement_status,
                    source_url=resolved_url,
                ))
                index += 1
                continue

            # Split oversized section cleanly at subsection/proviso/explanation unit boundaries
            units = _assemble_provision_units(root, children)
            prefix = f"[{spec.short_title or spec.title} | {section_ref}" + (f": {root.heading}" if root.heading else "") + "]"
            packed_texts: list[str] = []
            packed_units: list[dict[str, Any]] = []

            def flush_pack() -> None:
                nonlocal index
                if not packed_units:
                    return
                body_text = "\n".join(packed_texts)
                p_starts = [u["page_start"] for u in packed_units if u["page_start"] is not None]
                p_ends = [u["page_end"] for u in packed_units if u["page_end"] is not None]
                p_start = min(p_starts) if p_starts else root.page_start
                p_end = max(p_ends) if p_ends else root.page_end
                u_ocr_conf, u_review = _page_ocr_stats(pages, p_start, p_end, default_review)
                sub_refs = [u["subsection_ref"] for u in packed_units if u["subsection_ref"]]
                clause_refs = [u["clause_ref"] for u in packed_units if u["clause_ref"]]
                chunks.append(_build_chunk_record(
                    spec,
                    index=index,
                    content=f"{prefix}\n{body_text}",
                    source_checksum=source_checksum,
                    section_ref=section_ref,
                    subsection_ref=sub_refs[-1] if len(sub_refs) == 1 else (", ".join(sub_refs) if sub_refs else None),
                    clause_ref=clause_refs[-1] if len(clause_refs) == 1 else None,
                    chapter_ref=root.chapter_number,
                    heading=root.heading,
                    page_start=p_start,
                    page_end=p_end,
                    provision_key=packed_units[0]["provision_key"] if len(packed_units) == 1 else root.provision_key,
                    has_proviso=any(u["has_proviso"] for u in packed_units),
                    has_explanation=any(u["has_explanation"] for u in packed_units),
                    ocr_confidence=u_ocr_conf,
                    needs_manual_review=u_review,
                    effective_from=packed_units[0]["effective_from"],
                    effective_to=packed_units[0]["effective_to"],
                    commencement_status=packed_units[0]["commencement_status"],
                    source_url=resolved_url,
                ))
                index += 1
                packed_texts.clear()
                packed_units.clear()

            for unit in units:
                unit_words = _word_count(unit["text"])
                if unit_words > MAX_CHUNK_TOKENS:
                    flush_pack()
                    for seg in _split_oversized_text(unit["text"], max_tokens=MAX_CHUNK_TOKENS - 20, overlap=OVERLAP_TOKENS):
                        u_ocr_conf, u_review = _page_ocr_stats(pages, unit["page_start"], unit["page_end"], default_review)
                        chunks.append(_build_chunk_record(
                            spec,
                            index=index,
                            content=f"{prefix}\n{seg}",
                            source_checksum=source_checksum,
                            section_ref=section_ref,
                            subsection_ref=unit["subsection_ref"],
                            clause_ref=unit["clause_ref"],
                            chapter_ref=root.chapter_number,
                            heading=root.heading,
                            page_start=unit["page_start"],
                            page_end=unit["page_end"],
                            provision_key=unit["provision_key"],
                            has_proviso=unit["has_proviso"] and ("provided" in seg.casefold()),
                            has_explanation=unit["has_explanation"] and ("explanation" in seg.casefold()),
                            ocr_confidence=u_ocr_conf,
                            needs_manual_review=u_review,
                            effective_from=unit["effective_from"],
                            effective_to=unit["effective_to"],
                            commencement_status=unit["commencement_status"],
                            source_url=resolved_url,
                        ))
                        index += 1
                    continue

                current_words = _word_count("\n".join(packed_texts))
                if packed_units and current_words + unit_words + _word_count(prefix) > MAX_CHUNK_TOKENS:
                    flush_pack()
                packed_texts.append(unit["text"])
                packed_units.append(unit)
            flush_pack()
        return chunks

    # Non-statutory fallback: structural heading / paragraph chunking preserving page markers
    blocks: list[dict[str, Any]] = []
    current_heading: Optional[str] = None
    current_section: Optional[str] = None
    for page in pages:
        page_num = page.get("page")
        text = str(page.get("text") or "")
        for raw_para in re.split(r"\n{2,}", text):
            para = raw_para.strip()
            if not para:
                continue
            lines = [ln.strip() for ln in para.splitlines() if ln.strip()]
            first = lines[0]
            if first.startswith("#"):
                current_heading = first.lstrip("#").strip()[:240]
            elif re.match(r"^(?:Q\d*[.:]|Question\b)", first, re.I):
                current_heading = first[:240]
            sec_match = re.search(r"\b(?:section|sec\.?|rule)\s*([0-9]{1,3}[A-Za-z]?)\b", first, re.I)
            if sec_match:
                current_section = f"Section {sec_match.group(1)}"
            blocks.append({
                "text": "\n".join(lines),
                "heading": current_heading,
                "section_ref": current_section,
                "page": page_num,
            })

    if not blocks:
        return chunks

    buf: list[dict[str, Any]] = []
    buf_words = 0

    def flush_blocks() -> None:
        nonlocal index, buf_words
        if not buf:
            return
        content = canonicalize("\n\n".join(item["text"] for item in buf))
        p_nums = [int(item["page"]) for item in buf if item["page"] is not None]
        p_start = min(p_nums) if p_nums else None
        p_end = max(p_nums) if p_nums else None
        ocr_conf, needs_review = _page_ocr_stats(pages, p_start, p_end, default_review)
        heading = next((item["heading"] for item in reversed(buf) if item["heading"]), None)
        section_ref = next((item["section_ref"] for item in reversed(buf) if item["section_ref"]), None)
        chunks.append(_build_chunk_record(
            spec,
            index=index,
            content=content,
            source_checksum=source_checksum,
            section_ref=section_ref,
            subsection_ref=None,
            clause_ref=None,
            chapter_ref=None,
            heading=heading,
            page_start=p_start,
            page_end=p_end,
            provision_key=None,
            has_proviso=bool(re.search(r"\bprovided\s+that\b", content, re.I)),
            has_explanation=bool(re.search(r"\bexplanation\b", content, re.I)),
            ocr_confidence=ocr_conf,
            needs_manual_review=needs_review,
            effective_from=spec.effective_from,
            effective_to=spec.effective_to,
            commencement_status=spec.commencement_status,
            source_url=resolved_url,
        ))
        index += 1
        buf.clear()
        buf_words = 0

    for block in blocks:
        b_words = _word_count(block["text"])
        if b_words > MAX_CHUNK_TOKENS:
            flush_blocks()
            ocr_conf, needs_review = _page_ocr_stats(pages, block["page"], block["page"], default_review)
            for seg in _split_oversized_text(block["text"], max_tokens=TARGET_CHUNK_TOKENS, overlap=OVERLAP_TOKENS):
                chunks.append(_build_chunk_record(
                    spec,
                    index=index,
                    content=seg,
                    source_checksum=source_checksum,
                    section_ref=block["section_ref"],
                    subsection_ref=None,
                    clause_ref=None,
                    chapter_ref=None,
                    heading=block["heading"],
                    page_start=block["page"],
                    page_end=block["page"],
                    provision_key=None,
                    has_proviso=bool(re.search(r"\bprovided\s+that\b", seg, re.I)),
                    has_explanation=bool(re.search(r"\bexplanation\b", seg, re.I)),
                    ocr_confidence=ocr_conf,
                    needs_manual_review=needs_review,
                    effective_from=spec.effective_from,
                    effective_to=spec.effective_to,
                    commencement_status=spec.commencement_status,
                    source_url=resolved_url,
                ))
                index += 1
            continue

        heading_changed = bool(buf and block["heading"] and buf[-1]["heading"] and block["heading"] != buf[-1]["heading"])
        if buf and ((buf_words + b_words > TARGET_CHUNK_TOKENS) or (heading_changed and buf_words >= 120)):
            flush_blocks()
        buf.append(block)
        buf_words += b_words
    flush_blocks()
    return chunks


def verify_source(
    spec: SourceSpec,
    body: bytes,
    content_type: str,
    extracted: str,
    *,
    ocr_meta: Optional[dict[str, Any]] = None,
) -> tuple[str, str, list[str]]:
    """Verify downloaded content signature, expected terms, and OCR safety status.

    Keeps catalog ``review_status`` independent from download/extraction ``verification_status``,
    while requiring manual review whenever OCR confidence is below threshold.
    """
    haystack = normalize_match_text(extracted)
    missing = [
        term
        for term in spec.expected_terms
        if normalize_match_text(term) not in haystack
    ]
    if spec.source_kind == "pdf" and not looks_like_pdf(body, content_type):
        return "blocked", spec.review_status, ["download did not have a valid %PDF- signature"]
    if ocr_meta and ocr_meta.get("needs_manual_review"):
        reason = ocr_meta.get("ocr_status") or "ocr_low_confidence"
        warnings = [f"OCR requires manual review ({reason}) before statutory indexing"]
        if missing:
            warnings.extend(f"expected verification term not found: {term}" for term in missing)
        return "needs_review", "needs_manual_review", warnings
    if spec.source_kind == "html" and len(haystack) < 120:
        return "needs_review", spec.review_status, ["HTML extraction yielded insufficient readable content (< 120 chars)"]
    if missing:
        return "needs_review", spec.review_status, [f"expected verification term not found: {term}" for term in missing]
    if spec.source_tier == "internal_guidance" or spec.source_kind == "markdown":
        return "verified_internal", spec.review_status, []
    return "verified_official", spec.review_status, []


@dataclass(frozen=True)
class EmbeddingConfig:
    provider: str
    model: str
    dimensions: int
    api_key: str
    base_url: str
    batch_size: int


class ProviderRequestError(RuntimeError):
    def __init__(self, message: str, status: Optional[int] = None):
        super().__init__(message)
        self.status = status


def positive_int_env(name: str, default: int) -> int:
    raw = env(name, str(default)) or str(default)
    try:
        value = int(raw)
    except ValueError as exc:
        raise RuntimeError(f"{name} must be an integer") from exc
    if value <= 0:
        raise RuntimeError(f"{name} must be greater than zero")
    return value


def embedding_config() -> EmbeddingConfig:
    provider = (env("ZENOM_EMBEDDING_PROVIDER", DEFAULT_EMBEDDING_PROVIDER) or DEFAULT_EMBEDDING_PROVIDER).strip().lower()
    model = (env("ZENOM_EMBEDDING_MODEL", DEFAULT_EMBEDDING_MODEL) or DEFAULT_EMBEDDING_MODEL).strip()
    dimensions = positive_int_env("ZENOM_EMBEDDING_DIMENSIONS", EMBEDDING_DIMENSIONS)
    if dimensions != EMBEDDING_DIMENSIONS:
        raise RuntimeError(f"ZENOM_EMBEDDING_DIMENSIONS must be {EMBEDDING_DIMENSIONS} for the active Supabase schema")
    batch_size = positive_int_env("ZENOM_EMBEDDING_BATCH_SIZE", DEFAULT_EMBEDDING_BATCH_SIZE)
    if batch_size > MAX_EMBEDDING_BATCH_SIZE:
        raise RuntimeError(f"ZENOM_EMBEDDING_BATCH_SIZE must be <= {MAX_EMBEDDING_BATCH_SIZE}")
    if not model:
        raise RuntimeError("ZENOM_EMBEDDING_MODEL is required")
    if provider == "nvidia":
        api_key = env("NVIDIA_API_KEY")
        base_url = (env("ZENOM_NVIDIA_EMBEDDING_BASE_URL", DEFAULT_NVIDIA_EMBEDDING_BASE_URL) or DEFAULT_NVIDIA_EMBEDDING_BASE_URL).rstrip("/")
        if not api_key:
            raise RuntimeError("NVIDIA embedding provider is configured but NVIDIA_API_KEY is unavailable")
    elif provider == "gemini":
        api_key = env("GEMINI_API_KEY")
        base_url = (env("ZENOM_GEMINI_EMBEDDING_BASE_URL", DEFAULT_GEMINI_EMBEDDING_BASE_URL) or DEFAULT_GEMINI_EMBEDDING_BASE_URL).rstrip("/")
        if not api_key:
            raise RuntimeError("Gemini embedding provider is configured but GEMINI_API_KEY is unavailable")
    else:
        raise RuntimeError(f"Unsupported embedding provider '{provider}'; configure nvidia or gemini explicitly")
    return EmbeddingConfig(provider, model, dimensions, api_key, base_url, batch_size)


def build_nvidia_embedding_payload(config: EmbeddingConfig, inputs: list[str], input_type: str) -> dict[str, Any]:
    if input_type not in {"passage", "query"}:
        raise ValueError("NVIDIA embedding input_type must be passage or query")
    return {
        "input": inputs,
        "model": config.model,
        "input_type": input_type,
        "encoding_format": "float",
        "truncate": "NONE",
    }


def validate_embedding_vectors(vectors: Any, expected_count: int, dimensions: int) -> list[list[float]]:
    if not isinstance(vectors, list) or len(vectors) != expected_count:
        raise RuntimeError(f"embedding response count did not match request ({expected_count})")
    validated: list[list[float]] = []
    for index, vector in enumerate(vectors):
        if not isinstance(vector, list) or len(vector) != dimensions:
            actual = len(vector) if isinstance(vector, list) else "invalid"
            raise RuntimeError(f"embedding {index} dimension {actual} does not match vector({dimensions})")
        if any(isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(float(value)) for value in vector):
            raise RuntimeError(f"embedding {index} contained a non-finite or non-numeric value")
        validated.append([float(value) for value in vector])
    return validated


def provider_error_detail(provider: str, status: int, body: bytes) -> tuple[str, bool]:
    code = None
    message = ""
    try:
        payload = json.loads(body.decode("utf-8", "replace"))
        error = payload.get("error", payload) if isinstance(payload, dict) else {}
        if isinstance(error, dict):
            candidate = error.get("code") or error.get("type") or error.get("status")
            if isinstance(candidate, (str, int, float)):
                code = re.sub(r"[^A-Za-z0-9_.-]", "", str(candidate))[:80] or None
            raw_message = error.get("message")
            if isinstance(raw_message, str):
                message = raw_message.casefold()
    except Exception:
        pass
    hard_quota = any(term in message for term in ("quota", "billing", "insufficient", "credits", "exhausted", "monthly limit"))
    hard_auth = status in {401, 403} or any(term in message for term in ("invalid api key", "invalid_api_key", "authentication", "unauthorized", "permission"))
    if hard_quota:
        reason = "provider quota or billing limit"
    elif hard_auth:
        reason = "provider authentication or permission rejection"
    elif status == 429:
        reason = "provider rate limit"
    elif status >= 500:
        reason = "provider server error"
    else:
        reason = "provider request rejection"
    label = f"{provider} HTTP {status}"
    if code:
        label += f" ({code})"
    return f"{label}: {reason}", hard_quota or hard_auth


def retry_after_seconds(headers: Any, attempt: int) -> float:
    raw = headers.get("Retry-After") if headers else None
    try:
        if raw is not None:
            return max(0.0, min(float(raw), 30.0))
    except (TypeError, ValueError):
        pass
    return float(min(2 ** attempt, 8))


def provider_json_request(provider: str, url: str, api_key: str, payload: dict[str, Any]) -> dict[str, Any]:
    for attempt in range(EMBEDDING_MAX_RETRIES):
        request = Request(
            url,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Accept": "application/json", "Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
            method="POST",
        )
        try:
            with urlopen(request, timeout=180) as response:
                raw = response.read()
            parsed = json.loads(raw.decode("utf-8"))
            if not isinstance(parsed, dict):
                raise ProviderRequestError(f"{provider} returned a non-object response")
            return parsed
        except HTTPError as exc:
            body = exc.read(4096)
            detail, hard_failure = provider_error_detail(provider, exc.code, body)
            retryable = exc.code == 429 or exc.code in {500, 502, 503, 504}
            if retryable and not hard_failure and attempt + 1 < EMBEDDING_MAX_RETRIES:
                time.sleep(retry_after_seconds(exc.headers, attempt))
                continue
            raise ProviderRequestError(detail, exc.code) from exc
        except (TimeoutError, URLError, OSError) as exc:
            if attempt + 1 < EMBEDDING_MAX_RETRIES:
                time.sleep(float(min(2 ** attempt, 8)))
                continue
            raise ProviderRequestError(f"{provider} network or timeout failure: {type(exc).__name__}") from exc
        except json.JSONDecodeError as exc:
            raise ProviderRequestError(f"{provider} returned invalid JSON") from exc
    raise ProviderRequestError(f"{provider} request failed after bounded retries")


def embedding_batch(config: EmbeddingConfig, inputs: list[str], input_type: str) -> list[list[float]]:
    if config.provider == "nvidia":
        payload = build_nvidia_embedding_payload(config, inputs, input_type)
        response = provider_json_request(config.provider, f"{config.base_url}/embeddings", config.api_key, payload)
        data = response.get("data")
        if not isinstance(data, list):
            raise RuntimeError("NVIDIA embedding response did not contain data")
        indexed: list[tuple[int, Any]] = []
        for fallback_index, item in enumerate(data):
            if not isinstance(item, dict):
                raise RuntimeError("NVIDIA embedding response contained an invalid item")
            item_index = item.get("index", fallback_index)
            if not isinstance(item_index, int):
                raise RuntimeError("NVIDIA embedding response contained an invalid index")
            indexed.append((item_index, item.get("embedding")))
        indexed.sort(key=lambda item: item[0])
        if [item[0] for item in indexed] != list(range(len(inputs))):
            raise RuntimeError("NVIDIA embedding response indexes did not match request order")
        return validate_embedding_vectors([item[1] for item in indexed], len(inputs), config.dimensions)
    task_type = "RETRIEVAL_DOCUMENT" if input_type == "passage" else "RETRIEVAL_QUERY"
    payload = {
        "requests": [
            {
                "model": f"models/{config.model}",
                "content": {"parts": [{"text": text}]},
                "taskType": task_type,
                "outputDimensionality": config.dimensions,
            }
            for text in inputs
        ]
    }
    response = provider_json_request(config.provider, f"{config.base_url}/models/{config.model}:batchEmbedContents?key={config.api_key}", config.api_key, payload)
    embeddings = response.get("embeddings")
    if not isinstance(embeddings, list):
        raise RuntimeError("Gemini embedding response did not contain embeddings")
    return validate_embedding_vectors([item.get("values") if isinstance(item, dict) else None for item in embeddings], len(inputs), config.dimensions)


def embedding_batches(chunks: list[ChunkRecord], config: EmbeddingConfig, input_type: str = "passage") -> tuple[str | None, list[str]]:
    warnings: list[str] = []
    for start in range(0, len(chunks), config.batch_size):
        batch = chunks[start:start + config.batch_size]
        try:
            vectors = embedding_batch(config, [item.content for item in batch], input_type)
            for item, vector in zip(batch, vectors):
                item.embedding = vector
                item.embedding_model = config.model
        except Exception as exc:  # noqa: BLE001 - manifest preserves the exact failure
            warnings.append(f"{config.provider} embedding batch {start // config.batch_size + 1} failed: {exc}")
            return None, warnings
    return config.model, warnings


def rest_json(method: str, url: str, service_key: str, payload: Any, query: str = "") -> Any:
    body = None if method.upper() in {"GET", "HEAD"} or payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
    prefer = "return=representation"
    if method.upper() == "POST":
        prefer = "resolution=merge-duplicates,return=representation"
    elif method.upper() == "PATCH":
        prefer = "return=representation"
    request = Request(
        f"{url.rstrip('/')}{query}",
        data=body,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "apikey": service_key,
            "Authorization": f"Bearer {service_key}",
            "Prefer": prefer,
        },
        method=method,
    )
    with urlopen(request, timeout=120) as response:
        raw = response.read()
        return json.loads(raw.decode("utf-8")) if raw else None


def vector_dimension(value: Any) -> Optional[int]:
    if value is None:
        return None
    if isinstance(value, list):
        return len(value)
    raw = str(value).strip()
    if raw.startswith("[") and raw.endswith("]"):
        inner = raw[1:-1].strip()
        return 0 if not inner else len(inner.split(","))
    return None


def is_indexable_entry(entry: dict[str, Any]) -> tuple[bool, Optional[str]]:
    if entry.get("verification_status") not in {"verified_official", "verified_internal"}:
        return False, f"verification_status={entry.get('verification_status')}"
    if entry.get("review_status") in {"needs_manual_review", "deprecated"}:
        return False, f"review_status={entry.get('review_status')}"
    if entry.get("needs_manual_review"):
        return False, "needs_manual_review=true"
    ocr_status = entry.get("ocr_status") or "not_required"
    if ocr_status in {"ocr_low_confidence", "ocr_failed"}:
        return False, f"ocr_status={ocr_status}"
    return True, None


def build_document_row(spec: SourceSpec, entry: dict[str, Any]) -> dict[str, Any]:
    final_url = canonicalize_url(entry.get("source_url_final") or spec.source_url)
    metadata = {
        **(spec.metadata or {}),
        **(entry.get("metadata") or {}),
        "canonical_url": spec.canonical_url or final_url,
        "supersedes": spec.supersedes,
        "freshness": entry.get("freshness"),
        "commencement_schedule": entry.get("commencement_schedule", []),
    }
    return {
        "canonical_key": spec.key,
        "title": spec.title,
        "short_title": spec.short_title,
        "source_url": final_url,
        "publisher": spec.publisher,
        "authority_name": spec.authority_name,
        "document_type": spec.document_type,
        "source_tier": spec.source_tier,
        "jurisdiction": spec.jurisdiction,
        "territorial_scope": spec.territorial_scope,
        "language": spec.language,
        "version": spec.version,
        "act_number": spec.act_number,
        "notification_number": spec.notification_number,
        "enactment_date": spec.enactment_date,
        "publication_date": spec.publication_date,
        "effective_from": spec.effective_from,
        "effective_to": spec.effective_to,
        "commencement_status": spec.commencement_status,
        "audience_scope": spec.audience_scope,
        "retrieval_date": entry.get("retrieval_date") or RETRIEVAL_DATE,
        "last_verified_at": f"{entry.get('retrieval_date') or RETRIEVAL_DATE}T00:00:00Z",
        "file_checksum": entry.get("file_checksum"),
        "source_checksum": entry.get("source_checksum", entry.get("file_checksum")),
        "verification_status": entry["verification_status"],
        "review_status": entry.get("review_status", spec.review_status),
        "ocr_status": entry.get("ocr_status", "not_required"),
        "ingestion_status": "extracted",
        "extraction_status": entry.get("extraction_status"),
        "page_count": entry.get("page_count"),
        "supersedes_document_key": spec.supersedes[0] if spec.supersedes else None,
        "related_document_keys": spec.related_documents,
        "is_active": spec.commencement_status not in {"superseded", "repealed"} and spec.review_status != "deprecated",
        "extracted_text": None,
        "metadata": metadata,
    }


def _provision_identity_tuple(row: dict[str, Any]) -> tuple[str, str, str, str, str, str]:
    return (
        str(row.get("act_key") or ""),
        str(row.get("provision_type") or ""),
        str(row.get("provision_number") or ""),
        str(row.get("subsection_number") or ""),
        str(row.get("clause_number") or ""),
        str(row.get("content_hash") or ""),
    )


def _provision_db_payload(prov: ProvisionRecord, document_id: str, parent_id: Optional[str]) -> dict[str, Any]:
    return {
        "document_id": document_id,
        "act_key": prov.act_key,
        "provision_type": prov.provision_type,
        "provision_number": prov.provision_number,
        "subsection_number": prov.subsection_number,
        "clause_number": prov.clause_number,
        "parent_provision_id": parent_id,
        "chapter_number": prov.chapter_number,
        "heading": prov.heading,
        "provision_text": prov.provision_text,
        "proviso_text": prov.proviso_text,
        "explanation_text": prov.explanation_text,
        "illustration_text": prov.illustration_text,
        "amendment_notes": prov.amendment_notes,
        "jurisdiction": prov.jurisdiction,
        "source_url": prov.source_url,
        "page_start": prov.page_start,
        "page_end": prov.page_end,
        "publication_date": prov.publication_date,
        "effective_from": prov.effective_from,
        "effective_to": prov.effective_to,
        "commencement_status": prov.commencement_status,
        "commencement_notification": prov.commencement_notification,
        "version": prov.version,
        "content_hash": prov.content_hash,
        "metadata": {**prov.metadata, "provision_ref_key": prov.provision_key},
    }


def upsert_provisions(
    provisions: list[ProvisionRecord],
    document_id: str,
    supabase_url: str,
    service_key: str,
    *,
    rest_fn: Callable[..., Any] = rest_json,
) -> dict[str, str]:
    """Idempotently upsert parent then child legal_provisions and return provision_key -> id."""
    if not provisions:
        return {}
    existing_rows = rest_fn(
        "GET",
        f"{supabase_url}/rest/v1/legal_provisions",
        service_key,
        None,
        f"?select=id,act_key,provision_type,provision_number,subsection_number,clause_number,content_hash&document_id=eq.{document_id}",
    ) or []
    existing_map: dict[tuple[str, str, str, str, str, str], str] = {
        _provision_identity_tuple(row): row["id"]
        for row in existing_rows
        if isinstance(row, dict) and row.get("id")
    }

    key_to_id: dict[str, str] = {}
    parents = [p for p in provisions if p.parent_provision_key is None]
    mid_level = [p for p in provisions if p.parent_provision_key is not None and p.provision_type != "clause"]
    clauses = [p for p in provisions if p.parent_provision_key is not None and p.provision_type == "clause"]

    for batch_group in (parents, mid_level, clauses):
        to_insert: list[tuple[ProvisionRecord, dict[str, Any]]] = []
        pending_aliases: dict[tuple[str, str, str, str, str, str], list[str]] = {}
        for prov in batch_group:
            parent_id = key_to_id.get(prov.parent_provision_key) if prov.parent_provision_key else None
            payload = _provision_db_payload(prov, document_id, parent_id)
            ident = _provision_identity_tuple(payload)
            if ident in existing_map:
                existing_id = existing_map[ident]
                key_to_id[prov.provision_key] = existing_id
                rest_fn(
                    "PATCH",
                    f"{supabase_url}/rest/v1/legal_provisions",
                    service_key,
                    {
                        "parent_provision_id": parent_id,
                        "effective_from": prov.effective_from,
                        "effective_to": prov.effective_to,
                        "commencement_status": prov.commencement_status,
                        "commencement_notification": prov.commencement_notification,
                        "metadata": payload["metadata"],
                    },
                    f"?id=eq.{existing_id}",
                )
            elif ident in pending_aliases:
                # Duplicate identity tuple within the same batch would fail ON CONFLICT DO UPDATE;
                # skip duplicate insert and map all alias provision_keys to the single inserted id.
                pending_aliases[ident].append(prov.provision_key)
            else:
                pending_aliases[ident] = [prov.provision_key]
                to_insert.append((prov, payload))

        for start in range(0, len(to_insert), 100):
            slice_items = to_insert[start:start + 100]
            inserted = rest_fn(
                "POST",
                f"{supabase_url}/rest/v1/legal_provisions",
                service_key,
                [item[1] for item in slice_items],
                "?on_conflict=provision_key",
            )
            if not isinstance(inserted, list) or len(inserted) != len(slice_items):
                raise RuntimeError("legal_provisions insert count did not match payload")
            for (prov, payload), row in zip(slice_items, inserted):
                prov_id = row.get("id")
                if not prov_id:
                    raise RuntimeError(f"legal_provisions insert missing id for {prov.provision_key}")
                ident = _provision_identity_tuple(payload)
                for alias_key in pending_aliases.get(ident, [prov.provision_key]):
                    key_to_id[alias_key] = prov_id
                existing_map[ident] = prov_id

    return key_to_id


def apply_supersession_links(
    spec: SourceSpec,
    document_id: str,
    supabase_url: str,
    service_key: str,
    *,
    rest_fn: Callable[..., Any] = rest_json,
) -> list[str]:
    """Mark superseded documents inactive without deleting historical legal versions."""
    linked: list[str] = []
    for old_key in spec.supersedes:
        rows = rest_fn(
            "GET",
            f"{supabase_url}/rest/v1/knowledge_documents",
            service_key,
            None,
            f"?select=id,canonical_key,commencement_status&canonical_key=eq.{old_key}",
        )
        if isinstance(rows, list) and rows and rows[0].get("id"):
            next_status = "repealed" if rows[0].get("commencement_status") == "repealed" else "superseded"
            rest_fn(
                "PATCH",
                f"{supabase_url}/rest/v1/knowledge_documents",
                service_key,
                {
                    "superseded_by_document_id": document_id,
                    "commencement_status": next_status,
                    "is_active": False,
                },
                f"?id=eq.{rows[0]['id']}",
            )
            linked.append(old_key)
    return linked


def index_document(
    spec: SourceSpec,
    document: dict[str, Any],
    chunks: list[ChunkRecord],
    supabase_url: str,
    service_key: str,
    config: EmbeddingConfig,
    *,
    provisions: Optional[list[ProvisionRecord]] = None,
    rest_fn: Callable[..., Any] = rest_json,
) -> tuple[bool, str]:
    """Idempotently upsert document, provisions, and verified chunks; mark indexed last."""
    entry_check = {
        "verification_status": document.get("verification_status"),
        "review_status": document.get("review_status"),
        "needs_manual_review": any(chunk.needs_manual_review for chunk in chunks),
        "ocr_status": document.get("ocr_status"),
    }
    ok_to_index, block_reason = is_indexable_entry(entry_check)
    if not ok_to_index:
        raise RuntimeError(f"refusing to index unverified or blocked document {spec.key}: {block_reason}")

    for chunk in chunks:
        if chunk.needs_manual_review:
            raise RuntimeError(f"chunk {chunk.chunk_id} requires manual review and cannot be indexed")
        if chunk.embedding_model != config.model:
            raise RuntimeError(f"chunk {chunk.chunk_id} has no vector from the active embedding model")
        validate_embedding_vectors([chunk.embedding], 1, config.dimensions)

    document_payload = {**document, "ingestion_status": "extracted"}
    document_rows = rest_fn("POST", f"{supabase_url}/rest/v1/knowledge_documents", service_key, [document_payload], "?on_conflict=canonical_key")
    if not isinstance(document_rows, list) or not document_rows or not document_rows[0].get("id"):
        return False, "Supabase did not return the knowledge document id"
    document_id = document_rows[0]["id"]

    try:
        provision_ids = upsert_provisions(provisions or [], document_id, supabase_url, service_key, rest_fn=rest_fn)
        rows = []
        for chunk in chunks:
            rows.append({
                "chunk_id": chunk.chunk_id,
                "document_id": document_id,
                "chunk_index": chunk.chunk_index,
                "content": chunk.content,
                "content_hash": chunk.content_hash,
                "token_count": chunk.token_count,
                "section_ref": chunk.section_ref,
                "subsection_ref": chunk.subsection_ref,
                "clause_ref": chunk.clause_ref,
                "chapter_ref": chunk.chapter_ref,
                "heading": chunk.heading,
                "page_start": chunk.page_start,
                "page_end": chunk.page_end,
                "source_url": chunk.source_url,
                "document_version": chunk.document_version,
                "chunking_version": CHUNKING_VERSION,
                "provision_id": provision_ids.get(chunk.provision_key) if chunk.provision_key else None,
                "has_proviso": chunk.has_proviso,
                "has_explanation": chunk.has_explanation,
                "ocr_confidence": chunk.ocr_confidence,
                "needs_manual_review": chunk.needs_manual_review,
                "embedding": f"[{','.join(str(value) for value in chunk.embedding)}]" if chunk.embedding else None,
                "embedding_model": chunk.embedding_model,
                "metadata": chunk.metadata,
            })

        upserted_count = 0
        for start in range(0, len(rows), 100):
            batch = rows[start:start + 100]
            resp = rest_fn("POST", f"{supabase_url}/rest/v1/knowledge_chunks", service_key, batch, "?on_conflict=chunk_id")
            if isinstance(resp, list):
                upserted_count += len(resp)
            else:
                upserted_count += len(batch)

        if upserted_count != len(rows):
            raise RuntimeError(f"upserted chunk count {upserted_count} did not match expected {len(rows)}")

        if spec.supersedes:
            apply_supersession_links(spec, document_id, supabase_url, service_key, rest_fn=rest_fn)

        rest_fn(
            "PATCH",
            f"{supabase_url}/rest/v1/knowledge_documents",
            service_key,
            {"ingestion_status": "indexed", "updated_at": f"{RETRIEVAL_DATE}T00:00:00Z"},
            f"?canonical_key=eq.{spec.key}",
        )
        return True, document_id
    except Exception:
        try:
            rest_fn(
                "PATCH",
                f"{supabase_url}/rest/v1/knowledge_documents",
                service_key,
                {"ingestion_status": "failed"},
                f"?canonical_key=eq.{spec.key}",
            )
        except Exception:
            pass
        raise


def process_source(
    spec: SourceSpec,
    *,
    no_download: bool = False,
    pdf_backend: str = "auto",
) -> dict[str, Any]:
    warnings: list[str] = []
    if spec.source_kind == "markdown":
        try:
            path = resolve_workspace_path(spec.source_url)
            text = path.read_text(encoding="utf-8")
            checksum = sha256_text(canonicalize(text))
            pages, canonical_text, extraction_warnings, page_count, ocr_meta = extract_markdown(spec, text)
            warnings.extend(extraction_warnings)
            verification_status, review_status, ver_warnings = verify_source(spec, text.encode("utf-8"), "text/markdown", canonical_text, ocr_meta=ocr_meta)
            warnings.extend(ver_warnings)
            provisions = parse_legal_provisions(spec, pages, source_url=spec.source_url)
            chunks = build_chunks(spec, pages, checksum, provisions=provisions, ocr_meta=ocr_meta)
            freshness = assess_source_freshness(spec, RETRIEVAL_DATE)
            return {
                **asdict(spec),
                "source_url_final": spec.source_url,
                "http_status": None,
                "content_type": "text/markdown",
                "retrieval_date": RETRIEVAL_DATE,
                "file_checksum": checksum,
                "source_checksum": checksum,
                "verification_status": verification_status,
                "review_status": review_status,
                "ocr_status": ocr_meta["ocr_status"],
                "ocr_confidence": ocr_meta.get("average_ocr_confidence"),
                "needs_manual_review": ocr_meta["needs_manual_review"],
                "extraction_status": "native_text",
                "indexing_status": "not_requested",
                "page_count": page_count,
                "text_chars": len(canonical_text),
                "provisions": len(provisions),
                "chunks": len(chunks),
                "freshness": freshness,
                "warnings": warnings + freshness["warnings"],
                "provision_records": [asdict(item) for item in provisions],
                "chunk_records": [asdict(item) for item in chunks],
            }
        except Exception as exc:  # noqa: BLE001
            return {
                **asdict(spec),
                "source_url_final": spec.source_url,
                "http_status": None,
                "content_type": "text/markdown",
                "retrieval_date": RETRIEVAL_DATE,
                "verification_status": "blocked",
                "review_status": spec.review_status,
                "extraction_status": "failed_extraction",
                "ocr_status": "not_required",
                "ocr_confidence": None,
                "needs_manual_review": False,
                "page_count": 0,
                "provisions": 0,
                "chunks": 0,
                "indexing_status": "blocked",
                "status": "failed",
                "error": str(exc),
                "warnings": warnings,
            }

    if spec.source_kind == "collection":
        try:
            children = resolve_collection_links(spec)
        except Exception as exc:  # noqa: BLE001
            http_meta = _LAST_HTTP_META.get(canonicalize_url(spec.source_url), {})
            return {
                **asdict(spec),
                "source_url_final": http_meta.get("final_url") or spec.source_url,
                "http_status": getattr(exc, "status_code", None) or http_meta.get("http_status"),
                "content_type": getattr(exc, "content_type", None) or http_meta.get("content_type"),
                "status": "blocked",
                "verification_status": "blocked",
                "review_status": spec.review_status,
                "extraction_status": getattr(exc, "extraction_status", None) or "collection_failed",
                "ocr_status": "not_required",
                "ocr_confidence": None,
                "needs_manual_review": False,
                "page_count": 0,
                "provisions": 0,
                "chunks": 0,
                "indexing_status": "not_applicable_collection",
                "error": str(exc),
                "warnings": warnings,
                "retrieval_date": RETRIEVAL_DATE,
            }
        child_results = [process_source(child, no_download=no_download, pdf_backend=pdf_backend) for child in children]
        col_meta = _LAST_HTTP_META.get(canonicalize_url(spec.source_url), {})
        collection_record = {
            **asdict(spec),
            "source_url_final": col_meta.get("final_url") or spec.source_url,
            "http_status": col_meta.get("http_status"),
            "content_type": col_meta.get("content_type"),
            "retrieval_date": RETRIEVAL_DATE,
            "verification_status": "verified_official",
            "review_status": spec.review_status,
            "extraction_status": "collection_resolved",
            "ocr_status": "not_required",
            "ocr_confidence": None,
            "needs_manual_review": False,
            "page_count": 0,
            "provisions": sum(int(c.get("provisions") or 0) for c in child_results),
            "chunks": sum(int(c.get("chunks") or 0) for c in child_results),
            "indexing_status": "not_applicable_collection",
            "children_keys": [c.get("key") for c in child_results],
            "warnings": warnings,
        }
        return {"collection": collection_record, "children": child_results, "retrieval_date": RETRIEVAL_DATE}

    raw_path = RAW_DIR / f"{spec.key}.{'pdf' if spec.source_kind == 'pdf' else 'html'}"
    extracted_path = EXTRACTED_DIR / f"{spec.key}.json"
    final_url = canonicalize_url(spec.canonical_url or spec.source_url)
    http_status: Optional[int] = None
    content_type = "application/pdf" if spec.source_kind == "pdf" else "text/html"
    file_checksum: Optional[str] = None
    try:
        if no_download and raw_path.is_file():
            body = raw_path.read_bytes()
        else:
            body, content_type, final_url, transport_warning = request_bytes(spec.source_url, referer=spec.metadata.get("referer"))
            meta = _LAST_HTTP_META.get(final_url) or _LAST_HTTP_META.get(canonicalize_url(spec.source_url)) or {}
            http_status = meta.get("http_status")
            if transport_warning:
                warnings.append(transport_warning)
            if spec.source_kind == "pdf" and not looks_like_pdf(body, content_type):
                challenge_reason = detect_html_error_or_challenge(body, http_status)
                if challenge_reason:
                    raise HttpFetchError(
                        f"Expected PDF but received HTML response ({challenge_reason}) from {final_url}",
                        status_code=http_status,
                        content_type=content_type,
                        final_url=final_url,
                        extraction_status="failed_html_error_page",
                    )
                raise HttpFetchError(
                    f"Download did not have a valid %PDF- signature (content-type={content_type or 'unknown'}, url={final_url})",
                    status_code=http_status,
                    content_type=content_type,
                    final_url=final_url,
                    extraction_status="failed_invalid_pdf",
                )
            raw_path.write_bytes(body)

        file_checksum = sha256_bytes(body)
        if spec.source_kind == "pdf":
            pages, canonical_text, extraction_warnings, page_count, ocr_meta = extract_pdf(spec, body, pdf_backend=pdf_backend)
        else:
            pages, canonical_text, extraction_warnings, page_count, ocr_meta = extract_html(spec, body)
        warnings.extend(extraction_warnings)
        verification_status, review_status, verification_warnings = verify_source(spec, body, content_type, canonical_text[:120000], ocr_meta=ocr_meta)
        warnings.extend(verification_warnings)
        commencement_schedule = parse_commencement_schedule(canonical_text) if spec.document_type in {"notification", "commencement_notification"} else []
        provisions = parse_legal_provisions(spec, pages, source_url=final_url)
        chunks = build_chunks(spec, pages, file_checksum, provisions=provisions, ocr_meta=ocr_meta)
        freshness = assess_source_freshness(spec, RETRIEVAL_DATE)
        warnings.extend(freshness["warnings"])

        extraction_status = "native_text" if ocr_meta["ocr_status"] in {"native_complete", "not_required"} else ocr_meta["ocr_status"]
        extracted_payload = {
            "source_key": spec.key,
            "source_url": final_url,
            "http_status": http_status,
            "content_type": content_type,
            "retrieval_date": RETRIEVAL_DATE,
            "file_checksum": file_checksum,
            "extraction_status": extraction_status,
            "ocr_status": ocr_meta["ocr_status"],
            "ocr_confidence": ocr_meta.get("average_ocr_confidence"),
            "needs_manual_review": ocr_meta["needs_manual_review"],
            "ocr_meta": ocr_meta,
            "page_count": page_count,
            "warnings": warnings,
            "commencement_schedule": commencement_schedule,
            "canonical_text": canonical_text,
            "pages": pages,
            "provisions": [asdict(item) for item in provisions],
        }
        extracted_path.write_text(json.dumps(extracted_payload, ensure_ascii=False, indent=2), encoding="utf-8")
        return {
            **asdict(spec),
            "source_url_final": final_url,
            "http_status": http_status,
            "content_type": content_type,
            "retrieval_date": RETRIEVAL_DATE,
            "file_checksum": file_checksum,
            "source_checksum": file_checksum,
            "verification_status": verification_status,
            "review_status": review_status,
            "extraction_status": extraction_status,
            "ocr_status": ocr_meta["ocr_status"],
            "ocr_confidence": ocr_meta.get("average_ocr_confidence"),
            "needs_manual_review": ocr_meta["needs_manual_review"],
            "ocr_meta": ocr_meta,
            "page_count": page_count,
            "text_chars": len(canonical_text),
            "provisions": len(provisions),
            "chunks": len(chunks),
            "indexing_status": "not_requested",
            "freshness": freshness,
            "commencement_schedule": commencement_schedule,
            "warnings": warnings,
            "provision_records": [asdict(item) for item in provisions],
            "chunk_records": [asdict(item) for item in chunks],
        }
    except Exception as exc:  # noqa: BLE001
        err_meta = _LAST_HTTP_META.get(final_url) or _LAST_HTTP_META.get(canonicalize_url(spec.source_url)) or {}
        eff_final = getattr(exc, "final_url", None) or err_meta.get("final_url") or final_url
        eff_status = getattr(exc, "status_code", None) or http_status or err_meta.get("http_status")
        eff_ct = getattr(exc, "content_type", None) or err_meta.get("content_type") or content_type
        eff_ext_status = getattr(exc, "extraction_status", None) or ("failed_corrupt_pdf" if "Corrupted" in str(exc) or "Invalid" in str(exc) else "failed_extraction")
        return {
            **asdict(spec),
            "source_url_final": eff_final,
            "http_status": eff_status,
            "content_type": eff_ct,
            "file_checksum": file_checksum,
            "retrieval_date": RETRIEVAL_DATE,
            "verification_status": "blocked",
            "review_status": spec.review_status,
            "extraction_status": eff_ext_status,
            "ocr_status": "not_required" if spec.source_kind != "pdf" else "not_applicable",
            "ocr_confidence": None,
            "needs_manual_review": False,
            "page_count": 0,
            "provisions": 0,
            "chunks": 0,
            "indexing_status": "blocked",
            "status": "failed",
            "error": str(exc),
            "warnings": warnings,
        }


def flatten_collections(entry: dict[str, Any]) -> Iterable[dict[str, Any]]:
    if "collection" in entry and isinstance(entry["collection"], dict):
        yield entry["collection"]
    elif entry.get("source_kind") == "collection":
        yield entry


def flatten_entries(entry: dict[str, Any]) -> Iterable[dict[str, Any]]:
    if "children" in entry:
        for child in entry["children"]:
            yield from flatten_entries(child)
    else:
        yield entry


def load_existing_entries(
    *,
    source_keys: Optional[Iterable[str]] = None,
    catalog_path: Path = CATALOG_PATH,
    schema_path: Path = CATALOG_SCHEMA_PATH,
    manifest_path: Path = MANIFEST_PATH,
    extracted_dir: Path = EXTRACTED_DIR,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Load already-extracted verified entries without contacting external sources."""
    if not manifest_path.is_file():
        raise RuntimeError(f"knowledge manifest not found: {manifest_path}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    catalog_specs = {spec.key: spec for spec in source_specs(catalog_path=catalog_path, schema_path=schema_path)}
    requested = {k.strip() for k in (source_keys or []) if k and k.strip()}

    entries: list[dict[str, Any]] = []
    skipped: list[dict[str, str]] = []
    supported_extraction_statuses = {"native_text", "native_text_with_ocr_gaps", "ocr_applied"}

    for entry in manifest.get("documents", []):
        key = entry.get("key")
        if not key:
            skipped.append({"key": "unknown", "reason": "manifest entry has no key"})
            continue
        if requested and key not in requested:
            continue
        ok_to_index, block_reason = is_indexable_entry(entry)
        if not ok_to_index:
            skipped.append({"key": key, "reason": f"blocked by safety gate ({block_reason})"})
            continue
        extraction_status = entry.get("extraction_status")
        if extraction_status not in supported_extraction_statuses:
            skipped.append({"key": key, "reason": f"unsupported extraction status: {extraction_status}"})
            continue

        spec = catalog_specs.get(key) or SourceSpec.from_dict(entry)
        if spec.source_url.startswith("workspace://"):
            guidance_path = resolve_workspace_path(spec.source_url)
            if not guidance_path.is_file():
                skipped.append({"key": key, "reason": f"guidance file not found: {guidance_path}"})
                continue
            text = canonicalize(guidance_path.read_text(encoding="utf-8"))
            checksum = sha256_text(text)
            pages, _, _, _, ocr_meta = extract_markdown(spec, text)
        else:
            extracted_path = extracted_dir / f"{key}.json"
            if not extracted_path.is_file():
                skipped.append({"key": key, "reason": f"extraction report not found: {extracted_path}"})
                continue
            extracted = json.loads(extracted_path.read_text(encoding="utf-8"))
            checksum = extracted.get("file_checksum")
            pages = extracted.get("pages")
            ocr_meta = extracted.get("ocr_meta") or {"ocr_status": entry.get("ocr_status", "not_required"), "needs_manual_review": bool(extracted.get("needs_manual_review"))}
            if not checksum or not isinstance(pages, list):
                skipped.append({"key": key, "reason": "extraction report has no checksum or pages"})
                continue
            if entry.get("file_checksum") and checksum != entry["file_checksum"]:
                skipped.append({"key": key, "reason": "manifest and extraction checksums differ"})
                continue
            if ocr_meta.get("needs_manual_review"):
                skipped.append({"key": key, "reason": "extraction report requires manual OCR review"})
                continue

        provisions = parse_legal_provisions(spec, pages, source_url=entry.get("source_url_final", spec.source_url))
        chunks = build_chunks(spec, pages, checksum, provisions=provisions, ocr_meta=ocr_meta)
        expected_chunks = int(entry.get("chunks") or 0)
        if expected_chunks and len(chunks) != expected_chunks:
            skipped.append({"key": key, "reason": f"chunk count changed: manifest={expected_chunks}, rebuilt={len(chunks)}"})
            continue
        entries.append({
            **entry,
            "provision_records": [asdict(item) for item in provisions],
            "chunk_records": [asdict(item) for item in chunks],
        })

    if skipped:
        manifest = {**manifest, "index_skipped": skipped}
    return entries, manifest


def build_manifest_from_local(
    *,
    source_keys: Optional[Iterable[str]] = None,
    catalog_path: Path = CATALOG_PATH,
    schema_path: Path = CATALOG_SCHEMA_PATH,
    extracted_dir: Path = EXTRACTED_DIR,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Rebuild manifest entries purely from catalog + local guidance/extracted artifacts."""
    specs, catalog_summary = load_catalog(catalog_path, schema_path, verify_workspace_files=True)
    if source_keys:
        requested = {k.strip() for k in source_keys if k and k.strip()}
        specs = [s for s in specs if s.key in requested]
    entries: list[dict[str, Any]] = []
    for spec in specs:
        if spec.source_kind == "markdown":
            entries.append(process_source(spec, no_download=True))
            continue
        extracted_path = extracted_dir / f"{spec.key}.json"
        if extracted_path.is_file():
            extracted = json.loads(extracted_path.read_text(encoding="utf-8"))
            pages = extracted.get("pages") or []
            checksum = extracted.get("file_checksum") or ""
            ocr_meta = extracted.get("ocr_meta") or {"ocr_status": extracted.get("ocr_status", "not_required"), "needs_manual_review": bool(extracted.get("needs_manual_review"))}
            provisions = parse_legal_provisions(spec, pages, source_url=extracted.get("source_url", spec.source_url))
            chunks = build_chunks(spec, pages, checksum, provisions=provisions, ocr_meta=ocr_meta)
            freshness = assess_source_freshness(spec, extracted.get("retrieval_date"))
            entries.append({
                **asdict(spec),
                "source_url_final": extracted.get("source_url", spec.source_url),
                "retrieval_date": extracted.get("retrieval_date"),
                "file_checksum": checksum,
                "source_checksum": checksum,
                "verification_status": "needs_review" if ocr_meta.get("needs_manual_review") else "verified_official",
                "review_status": "needs_manual_review" if ocr_meta.get("needs_manual_review") else spec.review_status,
                "extraction_status": extracted.get("extraction_status"),
                "ocr_status": ocr_meta.get("ocr_status", "not_required"),
                "needs_manual_review": bool(ocr_meta.get("needs_manual_review")),
                "page_count": extracted.get("page_count"),
                "text_chars": len(extracted.get("canonical_text") or ""),
                "provisions": len(provisions),
                "chunks": len(chunks),
                "freshness": freshness,
                "warnings": list(extracted.get("warnings") or []) + freshness["warnings"],
                "provision_records": [asdict(item) for item in provisions],
                "chunk_records": [asdict(item) for item in chunks],
            })
        else:
            freshness = assess_source_freshness(spec, None)
            entries.append({
                **asdict(spec),
                "retrieval_date": None,
                "verification_status": "needs_review",
                "extraction_status": "not_extracted",
                "ocr_status": "not_required" if spec.source_kind != "pdf" else "unknown",
                "needs_manual_review": False,
                "provisions": 0,
                "chunks": 0,
                "freshness": freshness,
                "warnings": freshness["warnings"],
                "provision_records": [],
                "chunk_records": [],
            })
    return entries, catalog_summary


def parse_pgvector_list(raw: Any) -> Optional[list[float]]:
    if isinstance(raw, list):
        return [float(x) for x in raw]
    if isinstance(raw, str):
        text = raw.strip()
        if text.startswith("[") and text.endswith("]"):
            inner = text[1:-1].strip()
            if not inner:
                return []
            return [float(x) for x in inner.split(",")]
    return None


def existing_embedded_chunks(chunk_ids: list[str], supabase_url: str, service_key: str, config: EmbeddingConfig) -> dict[str, dict[str, Any]]:
    """Read existing chunk identities so a rerun embeds only missing rows."""
    found: dict[str, dict[str, Any]] = {}
    for start in range(0, len(chunk_ids), 100):
        batch = chunk_ids[start:start + 100]
        if not batch:
            continue
        query = "?select=chunk_id,content_hash,embedding_model,embedding,provision_id,chunking_version&chunk_id=in.(" + ",".join(batch) + ")"
        rows = rest_json("GET", f"{supabase_url}/rest/v1/knowledge_chunks", service_key, None, query)
        if isinstance(rows, list):
            for row in rows:
                if row.get("chunk_id") and row.get("embedding_model") == config.model and vector_dimension(row.get("embedding")) == config.dimensions:
                    found[row["chunk_id"]] = row
    return found


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--extract", action="store_true", help="download and extract official sources")
    parser.add_argument("--index", action="store_true", help="generate embeddings and upsert the shared Supabase index after extraction")
    parser.add_argument("--index-existing", action="store_true", help="index existing verified extraction artifacts without downloading sources")
    parser.add_argument("--no-download", action="store_true", help="reuse files already present in knowledge/raw")
    parser.add_argument("--validate-catalog", action="store_true", help="validate data/legal_sources.json against schema and semantic rules")
    parser.add_argument("--source-key", action="append", default=[], help="limit operation to specific catalog key(s) (repeatable or comma-separated)")
    parser.add_argument("--dry-run", action="store_true", help="evaluate pipeline without writing embeddings or database rows")
    parser.add_argument("--manifest-only", action="store_true", help="rebuild knowledge/manifest.json from local artifacts without downloads or DB writes")
    args = parser.parse_args()

    selected_keys = [part.strip() for raw in args.source_key for part in raw.split(",") if part.strip()]

    try:
        catalog_specs, catalog_summary = load_catalog(verify_workspace_files=True)
    except CatalogValidationError as exc:
        print(json.dumps({"valid": False, "errors": exc.errors}, indent=2), file=sys.stderr)
        return 2

    if args.validate_catalog and not (args.extract or args.index or args.index_existing or args.manifest_only):
        print(json.dumps(catalog_summary, indent=2))
        return 0

    if args.index_existing:
        args.index = True
        args.extract = False
    elif args.manifest_only:
        args.extract = False
        args.index = False
    elif not args.extract and not args.index:
        args.extract = True

    for directory in (RAW_DIR, EXTRACTED_DIR, GUIDANCE_DIR):
        directory.mkdir(parents=True, exist_ok=True)
    if BeautifulSoup is None or (PdfReader is None and pdfium is None):
        print("Missing required Python dependencies: install beautifulsoup4 and pypdfium2 (or pypdf).", file=sys.stderr)
        return 2

    existing_manifest: Optional[dict[str, Any]] = None
    if args.manifest_only:
        entries, catalog_summary = build_manifest_from_local(source_keys=selected_keys or None)
    elif args.index_existing:
        try:
            entries, existing_manifest = load_existing_entries(source_keys=selected_keys or None)
        except Exception as exc:  # noqa: BLE001
            print(f"Cannot index existing knowledge: {exc}", file=sys.stderr)
            return 2
    else:
        try:
            target_specs = source_specs(selected_keys or None)
        except CatalogValidationError as exc:
            print(f"Invalid --source-key filter: {exc}", file=sys.stderr)
            return 2
        entries = []
        for spec in target_specs:
            print(f"Processing {spec.key}…", flush=True)
            entries.append(process_source(spec, no_download=args.no_download))

    all_entries = list(flatten_entries({"children": entries}))
    embedding_warnings: list[str] = []
    all_chunks = [ChunkRecord(**chunk) for entry in all_entries for chunk in entry.get("chunk_records", [])]
    embedding_model = None
    supabase_url = env("SUPABASE_URL") or env("VITE_SUPABASE_URL")
    service_key = env("SUPABASE_SERVICE_ROLE_KEY")
    index_result: dict[str, Any] = {"status": "not_requested", "documents": 0, "chunks": 0, "provisions": 0, "embedding_model": embedding_model}

    if args.index and args.dry_run:
        indexable = [entry for entry in all_entries if is_indexable_entry(entry)[0]]
        blocked = [{"key": entry.get("key"), "reason": is_indexable_entry(entry)[1]} for entry in all_entries if not is_indexable_entry(entry)[0]]
        for entry in all_entries:
            entry["indexing_status"] = "dry_run_eligible" if is_indexable_entry(entry)[0] else "dry_run_blocked"
        index_result = {
            "status": "dry_run",
            "documents": len(indexable),
            "chunks": sum(int(entry.get("chunks", 0)) for entry in indexable),
            "provisions": sum(int(entry.get("provisions", 0)) for entry in indexable),
            "blocked_documents": blocked,
            "embedding_model": DEFAULT_EMBEDDING_MODEL,
        }
    elif args.index:
        if not supabase_url or not service_key:
            index_result = {"status": "blocked_missing_supabase_service_role_key", "documents": 0, "chunks": 0, "provisions": 0, "embedding_model": embedding_model}
        else:
            indexable_entries = [entry for entry in all_entries if is_indexable_entry(entry)[0]]
            indexable_chunks = [ChunkRecord(**chunk) for entry in indexable_entries for chunk in entry.get("chunk_records", [])]
            try:
                config = embedding_config()
                embedding_model = config.model
                complete_existing = existing_embedded_chunks([chunk.chunk_id for chunk in indexable_chunks], supabase_url, service_key, config) if indexable_chunks else {}
                pending_chunks: list[ChunkRecord] = []
                for chunk in indexable_chunks:
                    existing_row = complete_existing.get(chunk.chunk_id)
                    if existing_row and existing_row.get("content_hash") == chunk.content_hash:
                        reused_vec = parse_pgvector_list(existing_row.get("embedding"))
                        if reused_vec and len(reused_vec) == config.dimensions:
                            chunk.embedding = reused_vec
                            chunk.embedding_model = existing_row.get("embedding_model") or config.model
                            continue
                    pending_chunks.append(chunk)
                if pending_chunks:
                    generated_model, embedding_warnings = embedding_batches(pending_chunks, config)
                    if generated_model:
                        embedding_model = generated_model
                by_id = {chunk.chunk_id: chunk for chunk in indexable_chunks}
                for entry in indexable_entries:
                    entry["chunk_records"] = [asdict(by_id[chunk["chunk_id"]]) for chunk in entry.get("chunk_records", [])]
                if embedding_warnings:
                    for entry in indexable_entries:
                        entry.setdefault("warnings", []).extend(embedding_warnings)
            except Exception as exc:  # noqa: BLE001
                config = None
                pending_chunks = []
                complete_existing = {}
                index_result = {"status": "blocked_embedding_configuration", "documents": 0, "chunks": 0, "provisions": 0, "embedding_model": embedding_model, "errors": [str(exc)]}

            if config is not None and pending_chunks and any(chunk.embedding is None for chunk in pending_chunks):
                index_result = {"status": "blocked_embedding_failure", "documents": 0, "chunks": 0, "provisions": 0, "embedding_model": embedding_model, "errors": embedding_warnings}
            elif config is not None:
                indexed_documents = 0
                indexed_chunks = 0
                indexed_provisions = 0
                index_errors: list[str] = []
                document_results: list[dict[str, Any]] = []
                for entry in all_entries:
                    ok_to_index, block_reason = is_indexable_entry(entry)
                    if not ok_to_index:
                        entry["indexing_status"] = "skipped_blocked"
                        document_results.append({"key": entry.get("key"), "status": "skipped_blocked", "chunks": int(entry.get("chunks", 0)), "pending_chunks": 0, "detail": block_reason})
                        continue
                    spec = SourceSpec.from_dict(entry)
                    document = build_document_row(spec, entry)
                    provisions = [ProvisionRecord(**prov) for prov in entry.get("provision_records", [])]
                    chunks_for_document: list[ChunkRecord] = []
                    for chunk_dict in entry.get("chunk_records", []):
                        c_obj = ChunkRecord(**chunk_dict)
                        ex = complete_existing.get(c_obj.chunk_id)
                        already_linked = (
                            ex is not None
                            and ex.get("content_hash") == c_obj.content_hash
                            and ex.get("chunking_version") == CHUNKING_VERSION
                            and (not c_obj.provision_key or ex.get("provision_id") is not None)
                        )
                        if not already_linked:
                            chunks_for_document.append(c_obj)
                    try:
                        ok, detail = index_document(spec, document, chunks_for_document, supabase_url, service_key, config, provisions=provisions)
                        entry["indexing_status"] = "indexed" if ok else "failed"
                        document_results.append({
                            "key": entry["key"],
                            "status": "indexed" if ok else "failed",
                            "chunks": int(entry.get("chunks", 0)),
                            "provisions": len(provisions),
                            "pending_chunks": len(chunks_for_document),
                            "detail": detail,
                        })
                        if ok:
                            indexed_documents += 1
                            indexed_chunks += int(entry.get("chunks", 0))
                            indexed_provisions += len(provisions)
                        else:
                            index_errors.append(f"{entry['key']}: {detail}")
                    except Exception as exc:  # noqa: BLE001
                        entry["indexing_status"] = "failed"
                        index_errors.append(f"{entry['key']}: {exc}")
                        document_results.append({
                            "key": entry["key"],
                            "status": "failed",
                            "chunks": int(entry.get("chunks", 0)),
                            "provisions": len(provisions),
                            "pending_chunks": len(chunks_for_document),
                            "detail": str(exc),
                        })
                index_result = {
                    "status": "indexed" if not index_errors else "indexed_with_errors",
                    "documents": indexed_documents,
                    "chunks": indexed_chunks,
                    "provisions": indexed_provisions,
                    "embedding_model": embedding_model,
                    "errors": index_errors,
                    "documents_detail": document_results,
                }

    ocr_summary = _count_by(all_entries, lambda e: str(e.get("ocr_status") or "not_required"))
    freshness_summary = _count_by(all_entries, lambda e: str((e.get("freshness") or {}).get("freshness_status") or "unknown"))
    provisions_total = sum(int(entry.get("provisions", 0)) for entry in all_entries)

    collections_list = [col for entry in entries for col in flatten_collections(entry)]
    if args.index_existing and existing_manifest is not None:
        status_by_key = {str(e.get("key")): str(e.get("indexing_status") or "") for e in all_entries}
        updated_docs = [
            {**doc, "indexing_status": status_by_key.get(str(doc.get("key")), doc.get("indexing_status", "not_requested"))}
            for doc in existing_manifest.get("documents", [])
        ]
        summary = {
            **existing_manifest,
            "retrieval_date": RETRIEVAL_DATE,
            "chunking_version": CHUNKING_VERSION,
            "embedding_model": embedding_model,
            "embedding_warnings": embedding_warnings,
            "catalog_validation": catalog_summary,
            "ocr_summary": ocr_summary,
            "freshness_summary": freshness_summary,
            "provisions_total": provisions_total,
            "index": index_result,
            "documents": updated_docs,
        }
    else:
        summary = {
            "retrieval_date": RETRIEVAL_DATE,
            "chunking_version": CHUNKING_VERSION,
            "embedding_model": embedding_model,
            "embedding_warnings": embedding_warnings,
            "catalog_validation": catalog_summary,
            "ocr_summary": ocr_summary,
            "freshness_summary": freshness_summary,
            "provisions_total": provisions_total,
            "index": index_result,
            "collections": collections_list,
            "documents": [
                {k: v for k, v in flat.items() if k not in {"chunk_records", "provision_records"}}
                for entry in entries
                for flat in flatten_entries(entry)
            ],
        }
    if not args.dry_run:
        MANIFEST_PATH.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    total_documents = len(all_entries)
    total_chunks = sum(int(entry.get("chunks", 0)) for entry in all_entries)
    print(json.dumps({
        "documents": total_documents,
        "provisions": provisions_total,
        "chunks": total_chunks,
        "embedding_model": embedding_model,
        "ocr_summary": ocr_summary,
        "freshness_summary": freshness_summary,
        "index": index_result,
    }, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
