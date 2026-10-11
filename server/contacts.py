"""Verified-contact directory loader.

The repository ships with an empty directory because contact details must be
verified against current official sources before publication. Emergency lookup
is intentionally independent from legal retrieval.
"""

from __future__ import annotations

import json
from pathlib import Path


def load_contacts(path: Path) -> list[dict]:
    if not path.exists():
        return []
    with path.open("r", encoding="utf-8") as handle:
        contacts = json.load(handle)
    if not isinstance(contacts, list):
        raise ValueError("Verified contacts must be a JSON array.")
    valid: list[dict] = []
    for contact in contacts:
        if not isinstance(contact, dict):
            continue
        if not all(contact.get(field) for field in ("service_name", "jurisdiction", "source_url", "verified_at")):
            continue
        if not str(contact["source_url"]).startswith("https://"):
            continue
        valid.append({key: contact[key] for key in ("service_name", "jurisdiction", "phone", "official_url", "source_url", "verified_at", "availability") if key in contact})
    return valid
