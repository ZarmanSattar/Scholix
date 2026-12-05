"""Named sets of search filters.

A preset holds filter values only. No search text is ever stored, and a
preset is always read and written through the signed-in user's own row, so
one reader can never see or change another's.
"""
import unicodedata
import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, ConfigDict, StringConstraints, field_validator
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.me import get_me
from app.core.auth import get_current_clerk_user_id
from app.db.models import FilterPreset
from app.db.session import get_db
from app.search.filters import SearchFilters

router = APIRouter(prefix="/api/v1/filter-presets", tags=["filters"])

MAX_NAME = 60
MAX_PRESETS = 20

NAME_TAKEN = (
    "You already have a preset with this name. Choose another name."
)
TOO_MANY = "You can keep at most 20 presets. Delete one first."
NOT_FOUND = "Preset not found"
EMPTY_FILTERS = "A preset needs at least one filter."


class PresetCreate(BaseModel):
    """A new preset: a name, and the filters to remember under it."""

    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, StringConstraints(min_length=1, max_length=MAX_NAME)]
    filters: SearchFilters

    @field_validator("name", mode="before")
    @classmethod
    def _tidy(cls, value: object) -> object:
        if not isinstance(value, str):
            return value
        return " ".join(value.split())

    @field_validator("name")
    @classmethod
    def _plain_name(cls, value: str) -> str:
        if any(unicodedata.category(char) == "Cc" for char in value):
            raise ValueError("name must not contain control characters")
        return value

    @field_validator("filters")
    @classmethod
    def _not_empty(cls, value: SearchFilters) -> SearchFilters:
        if not value.settings():
            raise ValueError(EMPTY_FILTERS)
        return value


class PresetResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    filters: dict
    created_at: datetime


@router.get("", response_model=list[PresetResponse])
def list_presets(
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> list[FilterPreset]:
    """Return the caller's own presets, by name."""
    user = get_me(clerk_user_id=clerk_user_id, db=db)

    return list(
        db.execute(
            select(FilterPreset)
            .where(FilterPreset.user_id == user.id)
            .order_by(func.lower(FilterPreset.name), FilterPreset.id)
        )
        .scalars()
        .all()
    )


@router.post("", response_model=PresetResponse, status_code=status.HTTP_201_CREATED)
def create_preset(
    payload: PresetCreate,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> FilterPreset:
    """Save a new preset. An existing one is never overwritten."""
    user = get_me(clerk_user_id=clerk_user_id, db=db)

    kept = db.execute(
        select(func.count())
        .select_from(FilterPreset)
        .where(FilterPreset.user_id == user.id)
    ).scalar_one()
    if kept >= MAX_PRESETS:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=TOO_MANY
        )

    taken = db.execute(
        select(FilterPreset.id).where(
            FilterPreset.user_id == user.id,
            func.lower(FilterPreset.name) == payload.name.casefold(),
        )
    ).scalar_one_or_none()
    if taken is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=NAME_TAKEN
        )

    preset = FilterPreset(
        user_id=user.id,
        name=payload.name,
        # Only the values that were set, so a preset never implies a filter
        # the reader did not choose.
        filters=payload.filters.settings(),
    )
    db.add(preset)
    try:
        db.commit()
    except IntegrityError:
        # Two saves raced; the unique index settles it.
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=NAME_TAKEN
        ) from None

    db.refresh(preset)
    return preset


@router.delete("/{preset_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_preset(
    preset_id: uuid.UUID,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> Response:
    """Delete one of the caller's presets.

    The owner is part of the condition, so another user's preset is
    reported exactly like one that does not exist.
    """
    user = get_me(clerk_user_id=clerk_user_id, db=db)

    result = db.execute(
        delete(FilterPreset).where(
            FilterPreset.id == preset_id,
            FilterPreset.user_id == user.id,
        )
    )
    db.commit()

    if result.rowcount == 0:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=NOT_FOUND
        )

    return Response(status_code=status.HTTP_204_NO_CONTENT)
