"""What the summarizer can do right now.

The reply says which provider and model are in use and whether the parser
and the cache are answering. The provider is given by its label, so a
reader can see at a glance that the backup is the one running. It never
carries an address, a key or any other setting value.
"""
from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.me import get_me
from app.core.auth import get_current_clerk_user_id
from app.db.session import get_db
from app.papers import grobid, summary_keys
from app.summarize import provider as summary_provider

router = APIRouter(prefix="/api/v1/summarizer", tags=["summarizer"])


class SummarizerStatus(BaseModel):
    provider: str
    model: str
    parser_reachable: bool
    cache_reachable: bool


@router.get("/status", response_model=SummarizerStatus)
def read_status(
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> SummarizerStatus:
    """Whether summarizing is likely to work at the moment."""
    get_me(clerk_user_id=clerk_user_id, db=db)
    db.close()

    return SummarizerStatus(
        # "local" or "groq (backup)": the label, never the setting value.
        provider=summary_provider.label(),
        model=summary_provider.model(),
        parser_reachable=grobid.available(),
        # A cache that is down must not break this reply.
        cache_reachable=summary_keys.reachable(),
    )
