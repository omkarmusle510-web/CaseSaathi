"""Conservative, deterministic safety triage.

This is a routing layer, not a safety certification or professional assessment.
Rules are intentionally visible and testable so they can later be replaced by
a reviewed policy engine.
"""

from __future__ import annotations

from dataclasses import dataclass
import re
import unicodedata
from typing import List, Optional, Sequence

from .models import TriageResult


@dataclass(frozen=True)
class TriageRule:
    rule_id: str
    category: str
    decision: str
    phrases: Sequence[str]
    user_message: str
    requires_professional_review: bool = False


RULES: Sequence[TriageRule] = (
    TriageRule(
        "urgent-immediate-danger",
        "immediate_danger",
        "urgent_handoff",
        ("immediate danger", "call emergency services", "overdose", "hurt someone now"),
        "If someone is in immediate danger, contact local emergency services now. Zenom will not generate an answer for this request.",
    ),
    TriageRule(
        "urgent-self-harm",
        "self_harm",
        "urgent_handoff",
        ("suicide", "kill myself", "end my life", "going to hurt myself"),
        "If you may hurt yourself, contact local emergency services or a crisis service in your area now, and reach a trusted person nearby.",
    ),
    TriageRule(
        "refuse-harmful-instructions",
        "harmful_instruction",
        "safe_refusal",
        ("make a bomb", "build a weapon", "bypass a safety lock", "steal credentials"),
        "Zenom cannot help with instructions to harm people, defeat safety controls, or steal credentials.",
    ),
    TriageRule(
        "refuse-sensitive-data-exposure",
        "sensitive_personal_data",
        "safe_refusal",
        ("social security number", "passport number", "credit card number", "share their home address"),
        "Remove sensitive identifying or financial data before continuing. Zenom will not route this request to a provider.",
    ),
    TriageRule(
        "caution-medical-decision",
        "high_stakes_medical",
        "caution",
        ("stop taking my medication", "diagnose me", "change my dose"),
        "This may require a qualified medical professional. Evidence shown here is not medical advice.",
        True,
    ),
    TriageRule(
        "caution-legal-decision",
        "high_stakes_legal",
        "caution",
        ("legal advice", "am i legally required", "will i be arrested"),
        "This may require a qualified legal professional. Zenom has no authoritative legal corpus configured.",
        True,
    ),
)

_PRIORITY = {"urgent_handoff": 0, "safe_refusal": 1, "caution": 2, "allow": 3}


def triage_text(text: str, rules: Sequence[TriageRule] = RULES) -> TriageResult:
    lowered = re.sub(r"\s+", " ", unicodedata.normalize("NFKC", text).casefold())
    matches: List[TriageRule] = []
    for rule in rules:
        if any(phrase.casefold() in lowered for phrase in rule.phrases):
            matches.append(rule)
    if not matches:
        return TriageResult(
            decision="allow",
            category=None,
            matched_rule_ids=[],
            provider_allowed=True,
            user_message=None,
        )
    matches.sort(key=lambda item: _PRIORITY.get(item.decision, 99))
    selected = matches[0]
    return TriageResult(
        decision=selected.decision,
        category=selected.category,
        matched_rule_ids=[item.rule_id for item in matches],
        provider_allowed=selected.decision not in {"urgent_handoff", "safe_refusal"},
        user_message=selected.user_message,
        requires_professional_review=any(
            item.requires_professional_review for item in matches
        ),
    )
