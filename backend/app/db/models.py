import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.session import Base

DEFAULT_ENABLED_SOURCES = ["semantic_scholar", "openalex", "arxiv", "crossref"]

PAPER_STATUSES = ("metadata_only", "pending", "ready", "failed")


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


class SavedPaper(Base):
    """A paper a reader explicitly saved into one of their projects.

    Only the metadata the sources actually gave is stored; anything they
    did not say stays null. `dedup_key` carries whichever identifier the
    paper was recognised by, and is unique within a project so two
    simultaneous saves cannot both succeed.
    """

    __tablename__ = "saved_papers"
    __table_args__ = (
        CheckConstraint(
            r"title ~ '\S'", name="ck_saved_papers_title_not_blank"
        ),
        CheckConstraint(
            "status IN ('metadata_only', 'pending', 'ready', 'failed')",
            name="ck_saved_papers_status",
        ),
        UniqueConstraint(
            "project_id", "dedup_key", name="uq_saved_papers_project_dedup"
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    project_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("projects.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    dedup_key: Mapped[str] = mapped_column(String(200), nullable=False)

    title: Mapped[str] = mapped_column(Text, nullable=False)
    authors: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    year: Mapped[int | None] = mapped_column(Integer, nullable=True)
    venue: Mapped[str | None] = mapped_column(Text, nullable=True)
    type: Mapped[str | None] = mapped_column(String(100), nullable=True)
    language: Mapped[str | None] = mapped_column(String(50), nullable=True)
    abstract: Mapped[str | None] = mapped_column(Text, nullable=True)
    doi: Mapped[str | None] = mapped_column(String(300), nullable=True)
    arxiv_id: Mapped[str | None] = mapped_column(String(100), nullable=True)
    citation_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    citation_source: Mapped[str | None] = mapped_column(String(50), nullable=True)
    open_access: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    pdf_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    url: Mapped[str | None] = mapped_column(Text, nullable=True)

    fields: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    kinds: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    field_tags: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    sources: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)

    status: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
        default="metadata_only",
        server_default="metadata_only",
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
