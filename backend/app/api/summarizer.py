"""What the summarizer can do right now.

The reply says which provider and model are in use and whether the parser
and the cache are answering. It never carries an address, a key or any
other setting value.
"""
from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.me import get_me
from app.core.auth import get_current_clerk_user_id
from app.core.config import settings
from app.db.session import get_db
from app.papers import grobid, summary_keys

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

    provider = str(settings.summary_provider or "local")
    # Only the local provider exists in this step; the model shown is the
    # one the local provider would use.
    model = str(settings.qwen_model)

    return SummarizerStatus(
        provider=provider,
        model=model,
        parser_reachable=grobid.available(),
        # A cache that is down must not break this reply.
        cache_reachable=summary_keys.reachable(),
    )
