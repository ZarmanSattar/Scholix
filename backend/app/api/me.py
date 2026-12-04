import uuid
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.auth import get_current_clerk_user_id
from app.db.models import DeletionRequest, User
from app.db.session import get_db

router = APIRouter(prefix="/api/v1", tags=["profile"])

CitationStyle = Literal["IEEE", "APA", "MLA"]
Source = Literal["semantic_scholar", "openalex", "arxiv", "crossref"]

MAX_ROLE = 100
MAX_INSTITUTION = 200
MAX_INTERESTS = 20
MAX_INTEREST = 80


class MeResponse(BaseModel):
    """The signed-in user's own profile."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    academic_role: str | None
    institution: str | None
    research_interests: list
    citation_style: str
    enabled_sources: list


class PreferencesUpdate(BaseModel):
    """A full replacement of the signed-in user's preferences.

    Unknown keys are rejected, so a request cannot smuggle in a different
    user id or any other column.
    """

    model_config = ConfigDict(extra="forbid")

    academic_role: Annotated[str, StringConstraints(max_length=MAX_ROLE)] | None
    institution: Annotated[str, StringConstraints(max_length=MAX_INSTITUTION)] | None
    research_interests: Annotated[
        list[Annotated[str, StringConstraints(max_length=MAX_INTEREST)]],
        Field(max_length=MAX_INTERESTS),
    ]
    citation_style: CitationStyle
    enabled_sources: Annotated[list[Source], Field(max_length=len(Source.__args__))]

    @field_validator("academic_role", "institution", mode="before")
    @classmethod
    def _trim_to_none(cls, value: object) -> object:
        """Trim surrounding spaces; treat a blank string as "not set"."""
        if not isinstance(value, str):
            return value
        return value.strip() or None

    @field_validator("research_interests", mode="before")
    @classmethod
    def _clean_interests(cls, value: object) -> object:
        """Trim each interest, drop blanks, and drop case-insensitive repeats.

        Over-long entries are left in place so that length validation can
        reject them rather than silently truncating.
        """
        if not isinstance(value, list):
            return value

        cleaned: list[object] = []
        seen: set[str] = set()
        for item in value:
            if not isinstance(item, str):
                cleaned.append(item)
                continue
            trimmed = item.strip()
            if not trimmed:
                continue
            key = trimmed.casefold()
            if key in seen:
                continue
            seen.add(key)
            cleaned.append(trimmed)
        return cleaned

    @field_validator("enabled_sources", mode="before")
    @classmethod
    def _dedupe_sources(cls, value: object) -> object:
        """Drop repeated sources, keeping the order they were sent in."""
        if not isinstance(value, list):
            return value

        deduped: list[object] = []
        seen: set[object] = set()
        for item in value:
            try:
                if item in seen:
                    continue
                seen.add(item)
            except TypeError:
                # Unhashable, so it cannot be a valid source; let the type
                # validation below report it.
                pass
            deduped.append(item)
        return deduped


def _ensure_user(db: Session, clerk_user_id: str) -> None:
    """Create the caller's row if this is their first sign-in.

    Idempotent: concurrent requests for the same Clerk user leave exactly
    one row, and neither raises.

    Refuses outright while a deletion is in progress, so a request arriving
    mid-deletion cannot recreate the row that is being removed.
    """
    pending = db.execute(
        select(DeletionRequest.clerk_user_id).where(
            DeletionRequest.clerk_user_id == clerk_user_id
        )
    ).scalar_one_or_none()
    if pending is not None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account deletion in progress",
        )

    db.execute(
        insert(User)
        .values(clerk_user_id=clerk_user_id)
        .on_conflict_do_nothing(index_elements=["clerk_user_id"])
    )
    db.commit()


def _load_user(db: Session, clerk_user_id: str) -> User:
    return db.execute(
        select(User).where(User.clerk_user_id == clerk_user_id)
    ).scalar_one()


@router.get("/me", response_model=MeResponse)
def get_me(
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> User:
    """Return the caller's profile, creating it on first sign-in.

    The identity comes only from the verified session token; nothing in the
    request body, query string or headers can select a different user.
    """
    _ensure_user(db, clerk_user_id)
    return _load_user(db, clerk_user_id)


@router.put("/me", response_model=MeResponse)
def update_me(
    payload: PreferencesUpdate,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> User:
    """Replace the caller's preferences and return the stored values.

    The WHERE clause is bound to the verified Clerk user id, so one user's
    request can never touch another user's row.
    """
    _ensure_user(db, clerk_user_id)

    db.execute(
        update(User)
        .where(User.clerk_user_id == clerk_user_id)
        .values(
            academic_role=payload.academic_role,
            institution=payload.institution,
            research_interests=payload.research_interests,
            citation_style=payload.citation_style,
            enabled_sources=payload.enabled_sources,
        )
    )
    db.commit()

    return _load_user(db, clerk_user_id)
