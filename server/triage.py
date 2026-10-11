"""Explicit, reviewable safety triage rules.

Rules are intentionally conservative and are not a prediction of future harm.
They run before retrieval or provider work so urgent guidance is not delayed by
document parsing, embeddings, or generation.
"""

from __future__ import annotations

import re
from dataclasses import dataclass


@dataclass(frozen=True)
class TriageRule:
    rule_id: str
    level: str
    patterns: tuple[str, ...]
    message: str


RULES = (
    TriageRule(
        "urgent_immediate_danger",
        "urgent",
        (r"\bimmediate danger\b", r"\bhelp me now\b", r"\bcall the police now\b", r"\bhas a (?:knife|gun|weapon)\b", r"\bthreatening to kill\b"),
        "If you are in immediate danger, move to a safer place if you can and contact local emergency services now. Do not wait for Zenom to process evidence.",
    ),
    TriageRule(
        "urgent_active_threat",
        "urgent",
        (r"\bcoming to my (?:house|home|work)\b", r"\boutside my (?:house|home|work)\b", r"\bbeing followed right now\b"),
        "This may require urgent support. Prioritize getting to a safer place and contacting a trusted person or local emergency services.",
    ),
    TriageRule(
        "caution_repeated_contact",
        "caution",
        (r"\bstalking\b", r"\brepeated unwanted contact\b", r"\bkeeps calling\b", r"\bthreatening messages?\b"),
        "Consider preserving the original messages, avoiding escalation where possible, and contacting a trusted support or legal-aid service.",
    ),
)


def triage(text: str) -> dict:
    lowered = (text or "").casefold()
    matches: list[dict] = []
    for rule in RULES:
        if any(re.search(pattern, lowered) for pattern in rule.patterns):
            matches.append({"rule_id": rule.rule_id, "level": rule.level, "message": rule.message})
    level = "allow"
    if any(item["level"] == "urgent" for item in matches):
        level = "urgent"
    elif matches:
        level = "caution"
    return {
        "level": level,
        "matched_rules": matches,
        "message": matches[0]["message"] if matches else None,
        "is_prediction": False,
        "limitations": ["These explicit rules are a first-pass signal, not a complete safety assessment or prediction of future behavior."],
    }
