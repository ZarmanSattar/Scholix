import unicodedata
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, StringConstraints, field_validator
from sqlalchemy.orm import Session

from app.api.me import get_me
from app.core.auth import get_current_clerk_user_id
from app.db.session import get_db
from app.search import service
from app.search.filters import SearchFilters
from app.search.models import SOURCE_ORDER, SearchResponse

router = APIRouter(prefix="/api/v1", tags=["search"])

MAX_QUERY = 300

NO_SOURCES = (
    "No sources are switched on. Turn at least one on in Preferences, "
    "then search again."
)

NONE_CHOSEN = "None of the chosen sources is switched on in Preferences."


class SearchRequest(BaseModel):
    """A search phrase and, optionally, filters to narrow it.

    The sources to search start from the signed-in user's saved
    preferences. A request may take some of them away through
    `filters.sources`, but there is no way to add one, so a caller can
    never widen the search or name a source of their own.
    """

    model_config = ConfigDict(extra="forbid")

    query: Annotated[str, StringConstraints(min_length=1, max_length=MAX_QUERY)]
    filters: SearchFilters | None = None
    # Off unless the browser asks: nothing reaches the local model by
    # default.
    decompose: bool = False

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

    filters = payload.filters or SearchFilters()

    if filters.sources is not None:
        # Narrowing only: a source that is switched off stays off, and the
        # ones left out are never asked.
        chosen = set(filters.sources)
        enabled = [name for name in enabled if name in chosen]
        if not enabled:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail=NONE_CHOSEN
            )

    return service.run_search(
        clerk_user_id,
        payload.query,
        enabled,
        filters,
        decompose_query=payload.decompose,
    )
