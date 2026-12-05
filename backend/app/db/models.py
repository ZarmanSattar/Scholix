import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    String,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.session import Base

DEFAULT_ENABLED_SOURCES = ["semantic_scholar", "openalex", "arxiv", "crossref"]


class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    clerk_user_id: Mapped[str] = mapped_column(String, unique=True, nullable=False)
    academic_role: Mapped[str | None] = mapped_column(String, nullable=True)
    institution: Mapped[str | None] = mapped_column(String, nullable=True)
    research_interests: Mapped[list] = mapped_column(
        JSONB, nullable=False, default=list
    )
    citation_style: Mapped[str] = mapped_column(
        String, nullable=False, default="IEEE"
    )
    enabled_sources: Mapped[list] = mapped_column(
        JSONB, nullable=False, default=lambda: list(DEFAULT_ENABLED_SOURCES)
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class Project(Base):
    __tablename__ = "projects"
    __table_args__ = (
        CheckConstraint(r"name ~ '\S'", name="ck_projects_name_not_blank"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class DeletionRequest(Base):
    """Progress of a permanent account deletion.

    Keyed by the Clerk user id and deliberately *not* a foreign key to
    `users`, so the record survives the deletion of the user row and can
    still report progress on the remaining steps.
    """

    __tablename__ = "deletion_requests"

    clerk_user_id: Mapped[str] = mapped_column(String, primary_key=True)
    steps: Mapped[dict] = mapped_column(JSONB, nullable=False)
    requested_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class FilterPreset(Base):
    """A named set of search filters belonging to one user.

    Holds filter values only: no search text is ever stored here. The
    unique index is on the lowercased name, so one user cannot keep two
    presets whose names differ only in case.
    """

    __tablename__ = "filter_presets"
    __table_args__ = (
        CheckConstraint(r"name ~ '\S'", name="ck_filter_presets_name_not_blank"),
        Index(
            "uq_filter_presets_user_lower_name",
            "user_id",
            text("lower(name)"),
            unique=True,
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    filters: Mapped[dict] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
