"""Private case/evidence storage with server-side owner checks.

This is a local foundation, not a replacement for an authenticated production
identity provider. Every read and write still requires an owner id and checks
case ownership in the database, so tests can exercise isolation now.
"""

from __future__ import annotations

import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path

from .schemas import EvidenceRecord


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


class CaseStore:
    def __init__(self, database_path: Path) -> None:
        database_path.parent.mkdir(parents=True, exist_ok=True)
        self.connection = sqlite3.connect(database_path)
        self.connection.row_factory = sqlite3.Row
        self.connection.execute("PRAGMA foreign_keys = ON")
        self.connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS cases (
                case_id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                title TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS evidence (
                evidence_id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                case_id TEXT REFERENCES cases(case_id),
                filename TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                sha256 TEXT NOT NULL,
                status TEXT NOT NULL,
                extracted_text TEXT,
                incident_date TEXT,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS evidence_owner_idx ON evidence(owner_id);
            """
        )
        self.connection.commit()

    def create_case(self, owner_id: str, title: str) -> dict:
        if not owner_id or not title.strip():
            raise ValueError("owner_id and a non-empty title are required.")
        case_id = f"case_{uuid.uuid4().hex}"
        created_at = utc_now()
        self.connection.execute("INSERT INTO cases VALUES (?, ?, ?, ?)", (case_id, owner_id, title.strip()[:200], created_at))
        self.connection.commit()
        return {"case_id": case_id, "owner_id": owner_id, "title": title.strip()[:200], "created_at": created_at}

    def list_cases(self, owner_id: str) -> list[dict]:
        rows = self.connection.execute("SELECT * FROM cases WHERE owner_id = ? ORDER BY created_at DESC", (owner_id,)).fetchall()
        return [dict(row) for row in rows]

    def add_evidence(
        self,
        *,
        owner_id: str,
        case_id: str | None,
        filename: str,
        mime_type: str,
        size_bytes: int,
        sha256: str,
        status: str,
        extracted_text: str | None,
        incident_date: str | None,
    ) -> EvidenceRecord:
        if case_id:
            case = self.connection.execute("SELECT owner_id FROM cases WHERE case_id = ?", (case_id,)).fetchone()
            if case is None or case["owner_id"] != owner_id:
                raise PermissionError("The case is not owned by this user.")
        evidence_id = f"evidence_{uuid.uuid4().hex}"
        created_at = utc_now()
        self.connection.execute(
            "INSERT INTO evidence VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (evidence_id, owner_id, case_id, filename[:200], mime_type, size_bytes, sha256, status, extracted_text, incident_date, created_at),
        )
        self.connection.commit()
        return EvidenceRecord(evidence_id, owner_id, case_id, filename[:200], mime_type, size_bytes, sha256, status, extracted_text, incident_date, created_at)

    def get_evidence(self, owner_id: str, evidence_id: str) -> EvidenceRecord | None:
        row = self.connection.execute("SELECT * FROM evidence WHERE evidence_id = ? AND owner_id = ?", (evidence_id, owner_id)).fetchone()
        if row is None:
            return None
        return EvidenceRecord(**dict(row))
