"""Small standard-library HTTP API for the Zenom foundation."""

from __future__ import annotations

import base64
import json
import mimetypes
import secrets
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from .normalize import normalize_attachment
from .schemas import to_jsonable


MAX_BODY_BYTES = 8 * 1024 * 1024


class ZenomHandler(BaseHTTPRequestHandler):
    server_version = "ZenomFoundation/0.1"

    def log_message(self, format: str, *args) -> None:  # noqa: A003
        # Never log query text, filenames, evidence, or response bodies.
        self.server.logger(f"http method={self.command} path={urlparse(self.path).path} status={args[-1] if args else 'unknown'}")

    @property
    def application(self):
        return self.server.application

    def _send(self, payload, status: int = HTTPStatus.OK, content_type: str = "application/json") -> None:
        if content_type == "application/json":
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        else:
            raw = payload if isinstance(payload, bytes) else str(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", f"{content_type}; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(raw)

    def _read_json(self) -> dict:
        content_length = int(self.headers.get("Content-Length", "0"))
        if content_length <= 0 or content_length > MAX_BODY_BYTES:
            raise ValueError("Request body is empty or exceeds the configured request limit.")
        raw = self.rfile.read(content_length)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValueError("Request body must be valid JSON.") from exc
        if not isinstance(payload, dict):
            raise ValueError("Request body must be a JSON object.")
        return payload

    def _owner(self) -> str:
        owner = self.headers.get("X-Zenom-Owner", "").strip()
        if not owner or len(owner) > 120:
            raise PermissionError("A development owner header is required.")
        return owner

    def do_GET(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        if path == "/health":
            self._send(self.application.health())
            return
        if path == "/" or path == "/index.html":
            self._serve_static("index.html", "text/html")
            return
        if path.startswith("/web/"):
            name = path.removeprefix("/web/")
            content_type = mimetypes.guess_type(name)[0] or "application/octet-stream"
            self._serve_static(name, content_type)
            return
        if path == "/v1/cases":
            try:
                self._send({"cases": self.application.case_store.list_cases(self._owner())})
            except PermissionError as exc:
                self._send({"error": str(exc)}, HTTPStatus.UNAUTHORIZED)
            return
        self._send({"error": "Not found"}, HTTPStatus.NOT_FOUND)

    def _serve_static(self, name: str, content_type: str) -> None:
        root = self.application.web_root.resolve()
        target = (root / name).resolve()
        if root not in target.parents and target != root or not target.is_file():
            self._send({"error": "Not found"}, HTTPStatus.NOT_FOUND)
            return
        self._send(target.read_bytes(), content_type)

    def do_POST(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        try:
            payload = self._read_json()
            if path == "/v1/query":
                self._owner()
                result = self.application.pipeline.answer(
                    str(payload.get("question") or ""),
                    attachments=payload.get("attachments") if isinstance(payload.get("attachments"), list) else [],
                    conversation_context=str(payload.get("conversation_context") or ""),
                    top_k=int(payload.get("top_k", 5)),
                    filters=payload.get("filters") if isinstance(payload.get("filters"), dict) else None,
                    query_vector=payload.get("query_vector") if isinstance(payload.get("query_vector"), list) else None,
                )
                self._send(result)
                return
            if path == "/v1/cases":
                owner = self._owner()
                self._send({"case": self.application.case_store.create_case(owner, str(payload.get("title") or ""))}, HTTPStatus.CREATED)
                return
            if path == "/v1/evidence":
                owner = self._owner()
                self._create_evidence(owner, payload)
                return
            if path == "/v1/normalize":
                self._owner()
                from .normalize import normalize_input
                normalized = normalize_input(
                    str(payload.get("question") or ""),
                    payload.get("attachments") if isinstance(payload.get("attachments"), list) else [],
                    conversation_context=str(payload.get("conversation_context") or ""),
                    max_input_chars=self.application.settings.max_input_chars,
                    max_file_bytes=self.application.settings.max_file_bytes,
                )
                self._send(to_jsonable(normalized))
                return
            self._send({"error": "Not found"}, HTTPStatus.NOT_FOUND)
        except PermissionError as exc:
            self._send({"error": str(exc)}, HTTPStatus.UNAUTHORIZED)
        except (ValueError, TypeError, OverflowError) as exc:
            self._send({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
        except Exception:
            # Do not expose stack traces or private evidence to clients.
            self._send({"error": "Internal server error"}, HTTPStatus.INTERNAL_SERVER_ERROR)

    def _create_evidence(self, owner: str, payload: dict) -> None:
        attachment = {
            "name": payload.get("filename"),
            "mime_type": payload.get("mime_type"),
            "content_base64": payload.get("content_base64"),
            "extracted_text": payload.get("extracted_text"),
        }
        processed = normalize_attachment(
            attachment,
            max_file_bytes=self.application.settings.max_file_bytes,
            index=0,
        )
        if processed.status == "invalid":
            self._send({"error": processed.warning or "Invalid evidence"}, HTTPStatus.BAD_REQUEST)
            return
        record = self.application.case_store.add_evidence(
            owner_id=owner,
            case_id=str(payload.get("case_id")) if payload.get("case_id") else None,
            filename=processed.name,
            mime_type=processed.mime_type,
            size_bytes=len(base64.b64decode(payload["content_base64"], validate=True)),
            sha256=processed.sha256 or "",
            status=processed.status,
            extracted_text=processed.extracted_text,
            incident_date=str(payload.get("incident_date")) if payload.get("incident_date") else None,
        )
        self._send({"evidence": to_jsonable(record), "warning": processed.warning}, HTTPStatus.CREATED)


class ZenomApplication:
    def __init__(self, settings, pipeline, case_store, web_root: Path, logger=None) -> None:
        self.settings = settings
        self.pipeline = pipeline
        self.case_store = case_store
        self.web_root = web_root
        self.logger = logger or (lambda message: None)

    def health(self) -> dict:
        return {
            "status": "ok",
            "product": "Zenom",
            "providers": {
                "text_extractor": "local-utf8",
                "image_vision_ocr": "unavailable",
                "audio_transcription": "unavailable",
                "embeddings": "query-vector-only",
                "answer_generation": self.settings.generator_mode if self.settings.generator_mode != "off" else "unavailable",
            },
            "legal_corpus_sources": len(self.pipeline.knowledge_base.sources),
            "outbound_network": False,
            "authentication": "development-owner-header-only",
        }


def serve(application: ZenomApplication) -> None:
    httpd = ThreadingHTTPServer((application.settings.host, application.settings.port), ZenomHandler)
    httpd.application = application
    httpd.logger = application.logger
    application.logger(f"server listening host={application.settings.host} port={application.settings.port}")
    httpd.serve_forever()
