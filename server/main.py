"""Run the local Zenom foundation: ``python -m server.main``."""

from __future__ import annotations

import logging
from pathlib import Path

from .config import load_settings
from .contacts import load_contacts
from .http_api import ZenomApplication, serve
from .knowledge import KnowledgeBase
from .pipeline import ZenomPipeline
from .storage import CaseStore


def build_application() -> ZenomApplication:
    settings = load_settings()
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    knowledge_base = KnowledgeBase.from_path(settings.corpus_path)
    contacts_path = Path("data/verified_contacts.json")
    contacts = load_contacts(contacts_path)
    case_store = CaseStore(settings.database_path)
    logger = logging.getLogger("zenom")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    return ZenomApplication(
        settings=settings,
        pipeline=ZenomPipeline(knowledge_base, contacts, settings),
        case_store=case_store,
        web_root=Path("web"),
        logger=logger.info,
    )


if __name__ == "__main__":
    serve(build_application())
