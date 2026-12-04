import uuid

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.auth import get_current_clerk_user_id
from app.db.models import User
from app.db.session import get_db

router = APIRouter(prefix="/api/v1", tags=["profile"])


class MeResponse(BaseModel):
    """The signed-in user's own profile."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    academic_role: str | None
    institution: str | None
    research_interests: list
    citation_style: str
    enabled_sources: list


@router.get("/me", response_model=MeResponse)
def get_me(
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> User:
    """Return the caller's profile, creating it on first sign-in.

    The identity comes only from the verified session token; nothing in the
    request body, query string or headers can select a different user.
    """
    # Idempotent first-sign-in create: concurrent requests for the same
    # Clerk user leave exactly one row, and neither raises.
    db.execute(
        insert(User)
        .values(clerk_user_id=clerk_user_id)
        .on_conflict_do_nothing(index_elements=["clerk_user_id"])
    )
    db.commit()

    return db.execute(
        select(User).where(User.clerk_user_id == clerk_user_id)
    ).scalar_one()
