#!/usr/bin/env python3
"""Download, verify, extract, chunk, embed, and index Zenom trusted knowledge.

The script is deliberately server-side. It never reads private case evidence,
never places credentials in the frontend, and never marks a source verified
without checking the downloaded title/content against its official publisher.

Examples:
    python scripts/ingest_knowledge.py --extract
    python scripts/ingest_knowledge.py --index-existing

The first command is useful in an environment without Supabase/OpenAI secrets:
it still creates the reproducible local manifest and extraction reports. The
second command upserts the shared index when a service-role key is available.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import time
import unicodedata
from dataclasses import asdict, dataclass, field
from datetime import date
from pathlib import Path
from typing import Any, Iterable, Optional
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin, urlparse
from urllib.request import Request, urlopen

try:
    from bs4 import BeautifulSoup
except ImportError:  # pragma: no cover - reported by the CLI
    BeautifulSoup = None

try:
    from pypdf import PdfReader
except ImportError:  # pragma: no cover - reported by the CLI
    PdfReader = None


ROOT = Path(__file__).resolve().parents[1]
KNOWLEDGE = ROOT / "knowledge"
RAW_DIR = KNOWLEDGE / "raw"
EXTRACTED_DIR = KNOWLEDGE / "extracted"
GUIDANCE_DIR = KNOWLEDGE / "guidance"
MANIFEST_PATH = KNOWLEDGE / "manifest.json"
RETRIEVAL_DATE = date.today().isoformat()
CHUNKING_VERSION = "legal-aware-450t-60overlap-v1"
USER_AGENT = "ZenomKnowledgeIngest/1.0 (+https://zenom.local; official-source-retrieval)"
CURL_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36"
EMBEDDING_DIMENSIONS = 2048
DEFAULT_EMBEDDING_PROVIDER = "nvidia"
DEFAULT_EMBEDDING_MODEL = "nvidia/nemotron-3-embed-1b"
DEFAULT_NVIDIA_EMBEDDING_BASE_URL = "https://integrate.api.nvidia.com/v1"
DEFAULT_GEMINI_EMBEDDING_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
DEFAULT_EMBEDDING_BATCH_SIZE = 32
MAX_EMBEDDING_BATCH_SIZE = 64
EMBEDDING_MAX_RETRIES = 3


@dataclass
class SourceSpec:
    key: str
    title: str
    publisher: str
    source_url: str
    document_type: str
    jurisdiction: str = "India"
    version: Optional[str] = None
    publication_date: Optional[str] = None
    kind: str = "pdf"
    expected_terms: list[str] = field(default_factory=list)
    resolver: Optional[str] = None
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


DOTENV = load_dotenv(ROOT / ".env")


def env(name: str, default: Optional[str] = None) -> Optional[str]:
    return os.environ.get(name) or DOTENV.get(name) or default


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def sha256_text(value: str) -> str:
    return sha256_bytes(value.encode("utf-8"))


def canonicalize(text: str) -> str:
    text = unicodedata.normalize("NFKC", text).replace("\r\n", "\n").replace("\r", "\n")
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.split("\n")]
    return "\n".join(lines).strip()


def request_bytes(url: str) -> tuple[bytes, str, str, Optional[str]]:
    request = Request(url, headers={"User-Agent": USER_AGENT, "Accept": "text/html,application/pdf,*/*", "Referer": url})
    try:
        with urlopen(request, timeout=60) as response:
            body = response.read()
            return body, response.headers.get_content_type(), response.geturl(), None
    except Exception as original_error:
        # Several official Indian government hosts reject Python's default
        # user agent or expose an expired intermediate certificate. Retry with
        # curl, preserving the official host and recording a transport warning.
        curl_args = ["curl.exe", "-L", "--fail", "--silent", "--show-error", "-A", CURL_USER_AGENT]
        if "mha.gov.in" in url:
            curl_args.extend(["-e", "https://www.mha.gov.in/en/commoncontent/new-criminal-laws"])
        if "cybercrime.gov.in" in url:
            curl_args.append("-k")
        curl_args.append(url)
        try:
            result = subprocess.run(curl_args, check=True, capture_output=True, timeout=120)
            body = result.stdout
            content_type = "application/pdf" if body.startswith(b"%PDF-") else "text/html"
            return body, content_type, url, f"Python HTTPS retrieval failed ({original_error}); curl fallback used"
        except Exception:
            raise original_error


def looks_like_pdf(body: bytes, content_type: str) -> bool:
    return body.startswith(b"%PDF-") or content_type == "application/pdf"


def resolve_collection_links(spec: SourceSpec) -> list[SourceSpec]:
    body, _, final_url, _ = request_bytes(spec.source_url)
    if BeautifulSoup is None:
        raise RuntimeError("beautifulsoup4 is required to resolve official collection pages")
    soup = BeautifulSoup(body, "html.parser")
    for element in soup(["script", "style", "nav", "footer", "header"]):
        element.decompose()
    found: list[SourceSpec] = []
    for anchor in soup.select("a[href]"):
        href = urljoin(final_url, anchor.get("href", ""))
        text = " ".join(anchor.get_text(" ", strip=True).split())
        haystack = f"{text} {href}".casefold()
        if not any(token in haystack for token in (".pdf", "download", "document", "file")):
            continue
        if spec.resolver == "it-act":
            if not any(token in haystack for token in ("information technology", "it act", "information_technology", "it_act")):
                continue
            child_key = "information-technology-act-2000"
            child_title = "Information Technology Act, 2000"
            child_type = "legislation"
        else:
            if not any(token in haystack for token in ("data protection", "dpdp", "rules", "corrigendum", "commencement", "notification")):
                continue
            normalized = re.sub(r"[^a-z0-9]+", "-", text.casefold()).strip("-") or "document"
            child_key = f"{spec.key}-{normalized[:70]}"
            child_title = text or spec.title
            child_type = "corrigendum" if "corrigendum" in haystack else "rule"
        if href.lower().endswith(".pdf") or ".pdf?" in href.lower() or "/sites/" in href.lower() or "/static/" in href.lower():
            found.append(SourceSpec(
                key=child_key,
                title=child_title,
                publisher=spec.publisher,
                source_url=href,
                document_type=child_type,
                jurisdiction=spec.jurisdiction,
                version=spec.version,
                kind="pdf",
                expected_terms=spec.expected_terms,
                metadata={**spec.metadata, "collection_url": spec.source_url, "collection_link_text": text},
            ))
            if spec.resolver == "it-act":
                break
    if not found:
        raise RuntimeError(f"no qualifying official PDF links found on {spec.source_url}")
    unique: dict[str, SourceSpec] = {item.source_url: item for item in found}
    return list(unique.values())


def source_specs() -> list[SourceSpec]:
    return [
        SourceSpec("bns-2023", "Bharatiya Nyaya Sanhita, 2023", "Ministry of Home Affairs, Government of India", "https://www.mha.gov.in/sites/default/files/2024-04/250883_english_01042024.pdf", "legislation", version="enacted 2023; MHA English publication 1 April 2024", expected_terms=["BHARATIYA NYAYA SANHITA"]),
        SourceSpec("bsa-2023", "Bharatiya Sakshya Adhiniyam, 2023", "Ministry of Home Affairs, Government of India", "https://www.mha.gov.in/sites/default/files/2024-04/250882_english_01042024_0.pdf", "legislation", version="enacted 2023; MHA English publication 1 April 2024", expected_terms=["BHARATIYA SAKSHYA ADHINIYAM"]),
        SourceSpec("bnss-2023", "Bharatiya Nagarik Suraksha Sanhita, 2023", "Ministry of Home Affairs, Government of India", "https://www.mha.gov.in/sites/default/files/2024-04/250884_2_english_01042024.pdf", "legislation", version="enacted 2023; MHA English publication 1 April 2024", expected_terms=["BHARATIYA NAGARIK SURAKSHA SANHITA"]),
        SourceSpec("it-act-2000-collection", "Information Technology Act, 2000", "Ministry of Electronics and Information Technology, Government of India", "https://www.meity.gov.in/documents/act-and-policies/information-technology-act-2000-2-YjMwETMtQWa?pageTitle=Information-Technology-Act-2000", "legislation", kind="collection", resolver="it-act", expected_terms=["INFORMATION TECHNOLOGY ACT", "MINISTRY OF ELECTRONICS"]),
        SourceSpec("it-rules-2021-february-2026", "Information Technology (Intermediary Guidelines and Digital Media Ethics Code) Rules, 2021 — consolidated February 2026 version", "Ministry of Electronics and Information Technology, Government of India", "https://www.meity.gov.in/static/uploads/2026/02/550681ab908f8afb135b0ad42816a1c9.pdf", "rule", version="consolidated through February 2026 amendment", expected_terms=["INFORMATION TECHNOLOGY", "INTERMEDIARY GUIDELINES"]),
        SourceSpec("it-rules-2021-corrigendum-march-2026", "Information Technology Rules, 2021 — official corrigendum", "Ministry of Electronics and Information Technology, Government of India", "https://www.meity.gov.in/static/uploads/2026/03/20c30107195f68865104dd4e16176f4d.pdf", "corrigendum", version="March 2026 corrigendum", expected_terms=["CORRIGENDA", "INFORMATION TECHNOLOGY"]),
        SourceSpec("dpdp-act-2023", "Digital Personal Data Protection Act, 2023", "Ministry of Electronics and Information Technology, Government of India", "https://www.meity.gov.in/writereaddata/files/Digital%20Personal%20Data%20Protection%20Act%202023.pdf", "legislation", version="enacted 2023", expected_terms=["DIGITAL PERSONAL DATA PROTECTION ACT", "MINISTRY OF ELECTRONICS"]),
        SourceSpec("dpdp-rules-2025-collection", "Digital Personal Data Protection Rules, 2025 and related official documents", "Ministry of Electronics and Information Technology, Government of India", "https://www.meity.gov.in/documents/act-and-policies/digital-personal-data-protection-rules-2025-gDOxUjMtQWa?pageTitle=Digital-Personal-Data-Protection-Rules-2025", "rule", kind="collection", resolver="dpdp-rules", version="2025 collection", expected_terms=["DIGITAL PERSONAL DATA PROTECTION"]),
        SourceSpec("ncrp-citizen-manual", "National Cyber Crime Reporting Portal — Citizen Manual: Report Other Cyber Crime", "Ministry of Home Affairs / National Cyber Crime Reporting Portal, Government of India", "https://cybercrime.gov.in/UploadMedia/MHA-CitizenManualReportOtherCyberCrime-v10.pdf", "reporting_guidance", version="v10", expected_terms=["CYBER CRIME", "CITIZEN MANUAL"]),
        SourceSpec("ncrp-faq", "National Cyber Crime Reporting Portal — official FAQs", "National Cyber Crime Reporting Portal, Government of India", "https://www.cybercrime.gov.in/Webform/FAQ.aspx", "faq", kind="html", expected_terms=["CYBER CRIME"]),
        SourceSpec("erss-112", "Emergency Response Support System India — official emergency guidance", "Emergency Response Support System, Government of India", "https://112.gov.in/", "emergency_guidance", kind="html", expected_terms=["112"]),
    ]


def extract_pdf(spec: SourceSpec, body: bytes) -> tuple[list[dict[str, Any]], str, list[str], int]:
    if PdfReader is None:
        raise RuntimeError("pypdf is required for PDF extraction")
    reader = PdfReader(__import__("io").BytesIO(body))
    pages: list[dict[str, Any]] = []
    warnings: list[str] = []
    for number, page in enumerate(reader.pages, 1):
        text = canonicalize(page.extract_text() or "")
        if len(re.sub(r"\W+", "", text)) < 40:
            warnings.append(f"page {number} has missing or unusable embedded text; OCR review required")
        pages.append({"page": number, "text": text})
    canonical = "\n\n".join(f"[Page {item['page']}]\n{item['text']}" for item in pages if item["text"])
    status = "native_text" if not warnings else "native_text_with_ocr_gaps"
    return pages, canonical, warnings, len(reader.pages)


def extract_html(spec: SourceSpec, body: bytes) -> tuple[list[dict[str, Any]], str, list[str], int]:
    if BeautifulSoup is None:
        raise RuntimeError("beautifulsoup4 is required for HTML extraction")
    soup = BeautifulSoup(body, "html.parser")
    for element in soup(["script", "style", "nav", "footer", "header", "form", "noscript", "svg"]):
        element.decompose()
    root = soup.find("main") or soup.find("article") or soup.body or soup
    lines: list[str] = []
    for element in root.find_all(["h1", "h2", "h3", "h4", "p", "li", "td", "th"]):
        value = " ".join(element.get_text(" ", strip=True).split())
        if value and value not in lines:
            lines.append(value)
    if not lines:
        lines = [" ".join(root.get_text(" ", strip=True).split())]
    canonical = canonicalize("\n".join(lines))
    return [{"page": None, "text": canonical}], canonical, [], 0


def metadata_for_line(line: str, current: dict[str, Optional[str]]) -> dict[str, Optional[str]]:
    value = line.strip()
    section = re.search(r"\b(?:section|sec\.?|s\.)\s*([0-9]{1,3}[A-Za-z]?)", value, re.I)
    numbered = re.match(r"^([0-9]{1,3}[A-Za-z]?)\.\s+", value)
    chapter = re.search(r"\bchapter\s+([0-9IVXLC]+)\b", value, re.I)
    looks_heading = bool(section or numbered or chapter or (value.isupper() and 5 <= len(value) <= 180))
    next_meta = dict(current)
    if chapter:
        next_meta["chapter_ref"] = f"Chapter {chapter.group(1)}"
    if section:
        next_meta["section_ref"] = f"Section {section.group(1)}"
    elif numbered and looks_heading:
        next_meta["section_ref"] = f"Section {numbered.group(1)}"
    if looks_heading:
        next_meta["heading"] = value[:240]
    return next_meta


def build_chunks(spec: SourceSpec, pages: list[dict[str, Any]], source_checksum: str) -> list[ChunkRecord]:
    tokens: list[tuple[str, Optional[int], dict[str, Optional[str]]]] = []
    current: dict[str, Optional[str]] = {"section_ref": None, "chapter_ref": None, "heading": None}
    for page in pages:
        page_number = page.get("page")
        for raw_line in str(page.get("text") or "").splitlines():
            line = raw_line.strip()
            if not line:
                continue
            current = metadata_for_line(line, current)
            for token in re.findall(r"\S+", line):
                tokens.append((token, page_number, dict(current)))
    chunks: list[ChunkRecord] = []
    if not tokens:
        return chunks
    size, overlap = 450, 60
    start = 0
    index = 0
    while start < len(tokens):
        end = min(len(tokens), start + size)
        words = [item[0] for item in tokens[start:end]]
        content = canonicalize(" ".join(words))
        if content:
            locations = [item for item in tokens[start:end] if item[1] is not None]
            page_numbers = [item[1] for item in locations]
            metas = [item[2] for item in tokens[start:end]]
            section = next((item.get("section_ref") for item in reversed(metas) if item.get("section_ref")), None)
            chapter = next((item.get("chapter_ref") for item in reversed(metas) if item.get("chapter_ref")), None)
            heading = next((item.get("heading") for item in reversed(metas) if item.get("heading")), None)
            content_hash = sha256_text(content)
            raw_id = f"{spec.key}:{index}:{content_hash}"
            chunk_id = f"zk_{hashlib.sha256(raw_id.encode('utf-8')).hexdigest()[:28]}"
            chunks.append(ChunkRecord(
                chunk_id=chunk_id,
                chunk_index=index,
                content=content,
                content_hash=content_hash,
                token_count=len(words),
                section_ref=section,
                chapter_ref=chapter,
                heading=heading,
                page_start=min(page_numbers) if page_numbers else None,
                page_end=max(page_numbers) if page_numbers else None,
                source_url=spec.source_url,
                document_version=spec.version,
                metadata={"source_checksum": source_checksum, "chunking_version": CHUNKING_VERSION},
            ))
            index += 1
        if end >= len(tokens):
            break
        start = max(start + 1, end - overlap)
    return chunks


def verify_source(spec: SourceSpec, body: bytes, content_type: str, extracted: str) -> tuple[str, list[str]]:
    haystack = extracted.casefold()
    missing = [term for term in spec.expected_terms if term.casefold() not in haystack]
    if spec.kind == "pdf" and not looks_like_pdf(body, content_type):
        return "blocked", ["download did not have a PDF signature/content type"]
    if missing:
        return "needs_review", [f"expected verification term not found: {term}" for term in missing]
    return "verified_official", []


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
        except Exception as exc:  # noqa: BLE001 - manifest must preserve the blocker
            warnings.append(f"{config.provider} embedding batch {start // config.batch_size + 1} failed: {exc}")
            return None, warnings
    return config.model, warnings


def rest_json(method: str, url: str, service_key: str, payload: Any, query: str = "") -> Any:
    body = None if method.upper() in {"GET", "HEAD"} or payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = Request(
        f"{url.rstrip('/')}{query}",
        data=body,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "apikey": service_key,
            "Authorization": f"Bearer {service_key}",
            "Prefer": "resolution=merge-duplicates,return=representation" if method.upper() != "GET" else "return=representation",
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


def index_document(spec: SourceSpec, document: dict[str, Any], chunks: list[ChunkRecord], supabase_url: str, service_key: str, config: EmbeddingConfig) -> tuple[bool, str]:
    for chunk in chunks:
        if chunk.embedding_model != config.model:
            raise RuntimeError(f"chunk {chunk.chunk_id} has no vector from the active embedding model")
        validate_embedding_vectors([chunk.embedding], 1, config.dimensions)
    document_rows = rest_json("POST", f"{supabase_url}/rest/v1/knowledge_documents", service_key, [document], "?on_conflict=canonical_key")
    if not isinstance(document_rows, list) or not document_rows or not document_rows[0].get("id"):
        return False, "Supabase did not return the knowledge document id"
    document_id = document_rows[0]["id"]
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
            "chapter_ref": chunk.chapter_ref,
            "heading": chunk.heading,
            "page_start": chunk.page_start,
            "page_end": chunk.page_end,
            "source_url": chunk.source_url,
            "document_version": chunk.document_version,
            "chunking_version": CHUNKING_VERSION,
            "embedding": f"[{','.join(str(value) for value in chunk.embedding)}]" if chunk.embedding else None,
            "embedding_model": chunk.embedding_model,
            "metadata": chunk.metadata,
        })
    for start in range(0, len(rows), 100):
        rest_json("POST", f"{supabase_url}/rest/v1/knowledge_chunks", service_key, rows[start:start + 100], "?on_conflict=chunk_id")
    patch = Request(
        f"{supabase_url}/rest/v1/knowledge_documents?canonical_key=eq.{spec.key}",
        data=json.dumps({"ingestion_status": "indexed", "updated_at": f"{RETRIEVAL_DATE}T00:00:00Z"}).encode("utf-8"),
        headers={"Content-Type": "application/json", "apikey": service_key, "Authorization": f"Bearer {service_key}", "Prefer": "return=minimal"},
        method="PATCH",
    )
    with urlopen(patch, timeout=120):
        pass
    return True, document_id


def process_source(spec: SourceSpec, no_download: bool = False) -> dict[str, Any]:
    raw_path = RAW_DIR / f"{spec.key}.{'pdf' if spec.kind == 'pdf' else 'html'}"
    extracted_path = EXTRACTED_DIR / f"{spec.key}.json"
    warnings: list[str] = []
    source = spec
    if spec.kind == "collection":
        try:
            children = resolve_collection_links(spec)
        except Exception as exc:  # noqa: BLE001
            return {**asdict(spec), "status": "blocked", "verification_status": "blocked", "error": str(exc), "retrieval_date": RETRIEVAL_DATE}
        return {"collection": asdict(spec), "children": [process_source(child, no_download=no_download) for child in children], "retrieval_date": RETRIEVAL_DATE}
    try:
        if no_download and raw_path.is_file():
            body = raw_path.read_bytes()
            content_type = "application/pdf" if spec.kind == "pdf" else "text/html"
            final_url = spec.source_url
        else:
            body, content_type, final_url, transport_warning = request_bytes(spec.source_url)
            raw_path.write_bytes(body)
            if transport_warning:
                warnings.append(transport_warning)
        file_checksum = sha256_bytes(body)
        if spec.kind == "pdf":
            pages, canonical_text, extraction_warnings, page_count = extract_pdf(spec, body)
        else:
            pages, canonical_text, extraction_warnings, page_count = extract_html(spec, body)
        warnings.extend(extraction_warnings)
        verification_status, verification_warnings = verify_source(spec, body, content_type, canonical_text[:120000])
        warnings.extend(verification_warnings)
        chunks = build_chunks(spec, pages, file_checksum)
        extracted_payload = {"source_key": spec.key, "source_url": final_url, "retrieval_date": RETRIEVAL_DATE, "file_checksum": file_checksum, "extraction_status": "native_text_with_ocr_gaps" if extraction_warnings else "native_text", "page_count": page_count, "warnings": warnings, "canonical_text": canonical_text, "pages": pages}
        extracted_path.write_text(json.dumps(extracted_payload, ensure_ascii=False, indent=2), encoding="utf-8")
        return {
            **asdict(spec),
            "source_url_final": final_url,
            "retrieval_date": RETRIEVAL_DATE,
            "file_checksum": file_checksum,
            "source_checksum": file_checksum,
            "verification_status": verification_status,
            "extraction_status": extracted_payload["extraction_status"],
            "page_count": page_count,
            "text_chars": len(canonical_text),
            "chunks": len(chunks),
            "warnings": warnings,
            "chunk_records": [asdict(chunk) for chunk in chunks],
        }
    except Exception as exc:  # noqa: BLE001
        return {**asdict(source), "retrieval_date": RETRIEVAL_DATE, "verification_status": "blocked", "status": "failed", "error": str(exc), "warnings": warnings}


def flatten_entries(entry: dict[str, Any]) -> Iterable[dict[str, Any]]:
    if "children" in entry:
        for child in entry["children"]:
            yield from flatten_entries(child)
    else:
        yield entry


def load_existing_entries() -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Load only already-extracted, verified entries without contacting sources."""
    if not MANIFEST_PATH.is_file():
        raise RuntimeError(f"knowledge manifest not found: {MANIFEST_PATH}")
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    entries: list[dict[str, Any]] = []
    skipped: list[dict[str, str]] = []
    for entry in manifest.get("documents", []):
        if entry.get("verification_status") not in {"verified_official", "verified_internal"}:
            continue
        key = entry.get("key")
        if not key:
            skipped.append({"key": "unknown", "reason": "manifest entry has no key"})
            continue
        extraction_status = entry.get("extraction_status")
        if extraction_status not in {"native_text", "native_text_with_ocr_gaps"}:
            skipped.append({"key": key, "reason": f"unsupported extraction status: {extraction_status}"})
            continue
        spec = SourceSpec(**{field_name: entry[field_name] for field_name in SourceSpec.__dataclass_fields__ if field_name in entry})
        if spec.source_url.startswith("workspace://"):
            guidance_path = GUIDANCE_DIR / f"{key}.md"
            if not guidance_path.is_file():
                skipped.append({"key": key, "reason": f"guidance file not found: {guidance_path}"})
                continue
            text = canonicalize(guidance_path.read_text(encoding="utf-8"))
            checksum = sha256_text(text)
            pages = [{"page": None, "text": text}]
        else:
            extracted_path = EXTRACTED_DIR / f"{key}.json"
            if not extracted_path.is_file():
                skipped.append({"key": key, "reason": f"extraction report not found: {extracted_path}"})
                continue
            extracted = json.loads(extracted_path.read_text(encoding="utf-8"))
            checksum = extracted.get("file_checksum")
            pages = extracted.get("pages")
            if not checksum or not isinstance(pages, list):
                skipped.append({"key": key, "reason": "extraction report has no checksum or pages"})
                continue
            if entry.get("file_checksum") and checksum != entry["file_checksum"]:
                skipped.append({"key": key, "reason": "manifest and extraction checksums differ"})
                continue
        chunks = build_chunks(spec, pages, checksum)
        expected_chunks = int(entry.get("chunks") or 0)
        if len(chunks) != expected_chunks:
            skipped.append({"key": key, "reason": f"chunk count changed: manifest={expected_chunks}, rebuilt={len(chunks)}"})
            continue
        entries.append({**entry, "chunk_records": [asdict(chunk) for chunk in chunks]})
    if skipped:
        manifest = {**manifest, "index_skipped": skipped}
    return entries, manifest


def existing_embedded_chunks(chunk_ids: list[str], supabase_url: str, service_key: str, config: EmbeddingConfig) -> dict[str, dict[str, Any]]:
    """Read existing chunk identities so a rerun embeds only missing rows."""
    found: dict[str, dict[str, Any]] = {}
    for start in range(0, len(chunk_ids), 100):
        batch = chunk_ids[start:start + 100]
        if not batch:
            continue
        query = "?select=chunk_id,embedding_model,embedding&chunk_id=in.(" + ",".join(batch) + ")"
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
    args = parser.parse_args()
    if args.index_existing:
        args.index = True
        args.extract = False
    elif not args.extract and not args.index:
        args.extract = True
    for directory in (RAW_DIR, EXTRACTED_DIR, GUIDANCE_DIR):
        directory.mkdir(parents=True, exist_ok=True)
    if PdfReader is None or BeautifulSoup is None:
        print("Missing required Python dependencies: install pypdf and beautifulsoup4.", file=sys.stderr)
        return 2

    if args.index_existing:
        try:
            entries, existing_manifest = load_existing_entries()
        except Exception as exc:  # noqa: BLE001
            print(f"Cannot index existing knowledge: {exc}", file=sys.stderr)
            return 2
    else:
        existing_manifest = None
        entries = []
        for spec in source_specs():
            print(f"Processing {spec.key}…", flush=True)
            entries.append(process_source(spec, no_download=args.no_download))
        for path in sorted(GUIDANCE_DIR.glob("*.md")):
            spec = SourceSpec(path.stem, path.stem.replace("-", " ").title(), "Zenom", f"workspace://knowledge/guidance/{path.name}", "zenom_guidance", kind="html", expected_terms=["Zenom-authored guidance"])
            text = canonicalize(path.read_text(encoding="utf-8"))
            checksum = sha256_text(text)
            pages = [{"page": None, "text": text}]
            chunks = build_chunks(spec, pages, checksum)
            entries.append({**asdict(spec), "retrieval_date": RETRIEVAL_DATE, "file_checksum": checksum, "source_checksum": checksum, "verification_status": "verified_internal", "extraction_status": "native_text", "page_count": 0, "text_chars": len(text), "chunks": len(chunks), "warnings": [], "chunk_records": [asdict(chunk) for chunk in chunks]})

    all_entries = list(flatten_entries({"children": entries}))
    embedding_warnings: list[str] = []
    all_chunks = [ChunkRecord(**chunk) for entry in all_entries for chunk in entry.get("chunk_records", [])]
    embedding_model = None
    supabase_url = env("SUPABASE_URL") or env("VITE_SUPABASE_URL")
    service_key = env("SUPABASE_SERVICE_ROLE_KEY")
    index_result = {"status": "not_requested", "documents": 0, "chunks": 0, "embedding_model": embedding_model}
    if args.index:
        if not supabase_url or not service_key:
            index_result = {"status": "blocked_missing_supabase_service_role_key", "documents": 0, "chunks": 0, "embedding_model": embedding_model}
        else:
            try:
                config = embedding_config()
                embedding_model = config.model
                complete_existing = existing_embedded_chunks([chunk.chunk_id for chunk in all_chunks], supabase_url, service_key, config) if all_chunks else {}
                pending_chunks = [chunk for chunk in all_chunks if chunk.chunk_id not in complete_existing]
                if pending_chunks:
                    generated_model, embedding_warnings = embedding_batches(pending_chunks, config)
                    if generated_model:
                        embedding_model = generated_model
                by_id = {chunk.chunk_id: chunk for chunk in all_chunks}
                for entry in all_entries:
                    entry["chunk_records"] = [asdict(by_id[chunk["chunk_id"]]) for chunk in entry.get("chunk_records", [])]
                if embedding_warnings:
                    for entry in all_entries:
                        entry.setdefault("warnings", []).extend(embedding_warnings)
            except Exception as exc:  # noqa: BLE001 - preserve a sanitized, resumable blocker
                config = None
                pending_chunks = []
                complete_existing = {}
                index_result = {"status": "blocked_embedding_configuration", "documents": 0, "chunks": 0, "embedding_model": embedding_model, "errors": [str(exc)]}
            if config is not None and pending_chunks and any(chunk.embedding is None for chunk in pending_chunks):
                index_result = {"status": "blocked_embedding_failure", "documents": 0, "chunks": 0, "embedding_model": embedding_model, "errors": embedding_warnings}
            elif config is not None:
                indexed_documents = 0
                indexed_chunks = 0
                index_errors: list[str] = []
                document_results: list[dict[str, Any]] = []
                for entry in all_entries:
                    if entry.get("verification_status") not in {"verified_official", "verified_internal"}:
                        continue
                    spec = SourceSpec(**{key: entry[key] for key in SourceSpec.__dataclass_fields__ if key in entry})
                    document = {key: entry.get(key) for key in ("canonical_key", "title", "short_title", "source_url", "publisher", "document_type", "jurisdiction", "version", "publication_date")}
                    document["canonical_key"] = entry["key"]
                    document["source_url"] = entry.get("source_url_final", entry["source_url"])
                    document.update({"retrieval_date": RETRIEVAL_DATE, "file_checksum": entry.get("file_checksum"), "source_checksum": entry.get("source_checksum", entry.get("file_checksum")), "verification_status": entry["verification_status"], "ingestion_status": "extracted", "extraction_status": entry.get("extraction_status"), "page_count": entry.get("page_count"), "extracted_text": None, "metadata": entry.get("metadata", {})})
                    pending_for_document = [ChunkRecord(**chunk) for chunk in entry.get("chunk_records", []) if chunk.get("chunk_id") not in complete_existing]
                    try:
                        ok, detail = index_document(spec, document, pending_for_document, supabase_url, service_key, config)
                        document_result = {"key": entry["key"], "status": "indexed" if ok else "failed", "chunks": int(entry.get("chunks", 0)), "pending_chunks": len(pending_for_document), "detail": detail}
                        document_results.append(document_result)
                        if ok:
                            indexed_documents += 1
                            indexed_chunks += int(entry.get("chunks", 0))
                        else:
                            index_errors.append(f"{entry['key']}: {detail}")
                    except Exception as exc:  # noqa: BLE001
                        index_errors.append(f"{entry['key']}: {exc}")
                        document_results.append({"key": entry["key"], "status": "failed", "chunks": int(entry.get("chunks", 0)), "pending_chunks": len(pending_for_document), "detail": str(exc)})
                index_result = {"status": "indexed" if not index_errors else "indexed_with_errors", "documents": indexed_documents, "chunks": indexed_chunks, "embedding_model": embedding_model, "errors": index_errors, "documents_detail": document_results}

    if args.index_existing and existing_manifest is not None:
        summary = {**existing_manifest, "retrieval_date": RETRIEVAL_DATE, "chunking_version": CHUNKING_VERSION, "embedding_model": embedding_model, "embedding_warnings": embedding_warnings, "index": index_result}
    else:
        summary = {
            "retrieval_date": RETRIEVAL_DATE,
            "chunking_version": CHUNKING_VERSION,
            "embedding_model": embedding_model,
            "embedding_warnings": embedding_warnings,
            "index": index_result,
            "documents": [{key: value for key, value in entry.items() if key != "chunk_records"} for entry in entries for value in flatten_entries(entry)],
        }
    MANIFEST_PATH.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    total_documents = len(all_entries)
    total_chunks = sum(int(entry.get("chunks", 0)) for entry in all_entries)
    print(json.dumps({"documents": total_documents, "chunks": total_chunks, "embedding_model": embedding_model, "index": index_result}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
