"""Standard-library HTTP API and static UI server for Zenom."""

from __future__ import annotations

import json
import logging
import mimetypes
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any, Dict, Optional
from urllib.parse import urlparse

from .privacy import PrivacyError, request_metadata
from .service import ZenomService


LOGGER = logging.getLogger("zenom.api")
WEB_ROOT = Path(__file__).resolve().parent.parent / "web"


class ZenomRequestHandler(BaseHTTPRequestHandler):
    service: ZenomService = ZenomService()
    web_root: Path = WEB_ROOT

    server_version = "ZenomLocal/0.1"

    def setup(self) -> None:
        super().setup()
        self.connection.settimeout(5)

    def log_message(self, format: str, *args: Any) -> None:
        # Suppress request lines, URLs, query strings, and parser error details.
        LOGGER.info("HTTP event")

    def log_request(self, code: Any = "-", size: Any = "-") -> None:
        LOGGER.info("HTTP response status=%s", code)

    def _validate_local_request(self) -> None:
        try:
            host = urlparse("http://" + self.headers.get("Host", ""))
            if host.hostname not in {"localhost", "127.0.0.1"} or host.port != self.server.server_port:
                raise PrivacyError("request Host must match the local server")
            origin = self.headers.get("Origin")
            if origin:
                parsed = urlparse(origin)
                if parsed.scheme != "http" or parsed.hostname not in {"localhost", "127.0.0.1"} or parsed.port != self.server.server_port:
                    raise PrivacyError("cross-origin requests are not accepted")
        except ValueError as exc:
            raise PrivacyError("invalid local request origin") from exc

    def end_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; connect-src 'self'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _send_json(self, status: int, body: Dict[str, Any]) -> None:
        encoded = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(encoded)

    def _read_json(self) -> Dict[str, Any]:
        if self.headers.get("Transfer-Encoding"):
            raise PrivacyError("transfer-encoded bodies are not accepted")
        if self.headers.get_content_type() != "application/json":
            raise PrivacyError("Content-Type must be application/json")
        raw_length = self.headers.get("Content-Length", "")
        try:
            content_length = int(raw_length)
        except ValueError as exc:
            raise PrivacyError("Content-Length must be an integer") from exc
        if content_length < 0 or content_length > self.service.policy.max_body_bytes:
            raise PrivacyError("request body exceeds the local size limit")
        raw = self.rfile.read(content_length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise PrivacyError("request body must be UTF-8 JSON") from exc
        if not isinstance(parsed, dict):
            raise PrivacyError("request body must be a JSON object")
        return parsed

    def _handle_error(self, status: int, message: str) -> None:
        self._send_json(status, {"error": message})

    def do_GET(self) -> None:  # noqa: N802 - stdlib handler API
        try:
            self._validate_local_request()
        except PrivacyError as exc:
            self._handle_error(HTTPStatus.FORBIDDEN, str(exc))
            return
        path = urlparse(self.path).path
        if path == "/health":
            self._send_json(HTTPStatus.OK, self.service.health())
            return
        if path == "/":
            self._serve_static("index.html")
            return
        if path in {"/app.js", "/styles.css"}:
            self._serve_static(path.lstrip("/"))
            return
        self._handle_error(HTTPStatus.NOT_FOUND, "not found")

    def _serve_static(self, name: str) -> None:
        allowed = {"index.html", "app.js", "styles.css"}
        if name not in allowed:
            self._handle_error(HTTPStatus.NOT_FOUND, "not found")
            return
        file_path = self.web_root / name
        if not file_path.is_file():
            self._handle_error(HTTPStatus.NOT_FOUND, "static file not found")
            return
        payload = file_path.read_bytes()
        content_type = mimetypes.guess_type(name)[0] or "application/octet-stream"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type + "; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_POST(self) -> None:  # noqa: N802 - stdlib handler API
        path = urlparse(self.path).path
        try:
            self._validate_local_request()
            payload = self._read_json()
            LOGGER.debug("request metadata: %s", request_metadata(payload))
            if path == "/v1/normalize":
                source = self.service.normalize(payload)
                self._send_json(HTTPStatus.OK, source.to_dict())
            elif path == "/v1/sources":
                source = self.service.ingest(payload)
                self._send_json(HTTPStatus.OK, source.to_dict())
            elif path == "/v1/query":
                query = payload.get("query")
                if not isinstance(query, str):
                    raise PrivacyError("query must be a string")
                top_k = payload.get("top_k", 5)
                query_vector = payload.get("query_vector")
                if query_vector is not None and not isinstance(query_vector, list):
                    raise PrivacyError("query_vector must be a list of numbers or null")
                result = self.service.query(query, top_k=top_k, query_vector=query_vector)
                self._send_json(HTTPStatus.OK, result)
            elif path == "/v1/citations/validate":
                self._send_json(
                    HTTPStatus.OK, self.service.validate_answer_payload(payload)
                )
            elif path == "/v1/fixture-vectors":
                if payload.get("synthetic_fixture") is not True:
                    raise PrivacyError("fixture vector registration requires synthetic_fixture=true")
                chunk_id = payload.get("chunk_id")
                if not isinstance(chunk_id, str) or chunk_id not in self.service.chunks:
                    raise PrivacyError("fixture vector chunk is not indexed")
                self.service.add_fixture_vector(chunk_id, payload.get("vector"))
                self._send_json(HTTPStatus.OK, {"status": "fixture_registered", "warning": "Injected vectors are fixtures, not production semantic embeddings."})
            else:
                self._handle_error(HTTPStatus.NOT_FOUND, "not found")
        except PrivacyError as exc:
            self._handle_error(HTTPStatus.BAD_REQUEST, str(exc))
        except KeyError as exc:
            self._handle_error(HTTPStatus.BAD_REQUEST, str(exc))
        except ValueError as exc:
            self._handle_error(HTTPStatus.BAD_REQUEST, str(exc))
        except (TypeError, OverflowError):
            self._handle_error(HTTPStatus.BAD_REQUEST, "invalid request field types")


class ZenomHTTPServer(HTTPServer):
    allow_reuse_address = True


def create_server(host: str = "127.0.0.1", port: int = 8765, service: Optional[ZenomService] = None) -> ZenomHTTPServer:
    """Create a localhost-by-default server; no network calls are made."""

    if host not in {"127.0.0.1", "localhost"}:
        raise ValueError("this unauthenticated foundation only binds to localhost")
    class LocalHandler(ZenomRequestHandler):
        pass
    LocalHandler.service = service or ZenomService()
    return ZenomHTTPServer((host, port), LocalHandler)
