import unicodedata
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, StringConstraints, field_validator
from sqlalchemy.orm import Session

from app.api.me import get_me
from app.core.auth import get_current_clerk_user_id
from app.db.session import get_db
from app.search import service
from app.search.models import SOURCE_ORDER, SearchResponse

router = APIRouter(prefix="/api/v1", tags=["search"])

MAX_QUERY = 300

NO_SOURCES = (
    "No sources are switched on. Turn at least one on in Preferences, "
    "then search again."
)


class SearchRequest(BaseModel):
    """A search phrase, and nothing else.

    The sources to search are taken from the signed-in user's saved
    preferences, never from the request, so a caller cannot widen the
    search or name a source of their own.
    """

    model_config = ConfigDict(extra="forbid")

    query: Annotated[str, StringConstraints(min_length=1, max_length=MAX_QUERY)]

    @field_validator("query", mode="before")
    @classmethod
    def _tidy(cls, value: object) -> object:
        """Collapse every run of whitespace to one space and trim."""
        if not isinstance(value, str):
            return value
        return " ".join(value.split())

    @field_validator("query")
    @classmethod
    def _no_control_characters(cls, value: str) -> str:
        if any(unicodedata.category(char) == "Cc" for char in value):
            raise ValueError("query must not contain control characters")
        return value


@router.post("/search", response_model=SearchResponse)
def search_papers(
    payload: SearchRequest,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> SearchResponse:
    """Search the user's enabled sources for papers.

    Raises 403 by way of get_me when the account is being deleted.
    """
    user = get_me(clerk_user_id=clerk_user_id, db=db)
    enabled = [name for name in SOURCE_ORDER if name in set(user.enabled_sources or [])]

    # Hold no database session open while waiting on external sources.
    db.close()

    if not enabled:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=NO_SOURCES
        )

    return service.run_search(clerk_user_id, payload.query, enabled)
