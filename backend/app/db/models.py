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


JOB_KINDS = ("parse", "summarize")
JOB_STATES = ("queued", "running", "completed", "failed", "cancelled")
SUMMARY_LEVELS = ("tldr", "overview", "structured")
SUMMARY_MODES = ("full_text", "abstract_only")


class PaperFile(Base):
    """The uploaded PDF for one saved paper.

    One row per saved paper. The bytes live on disk; this row records what
    was accepted and what the parser made of it.
    """

    __tablename__ = "paper_files"
    __table_args__ = (
        UniqueConstraint("paper_id", name="uq_paper_files_paper"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    paper_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("saved_papers.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    paper_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    byte_size: Mapped[int] = mapped_column(Integer, nullable=False)
    pages: Mapped[int] = mapped_column(Integer, nullable=False)
    parser_version: Mapped[str | None] = mapped_column(String(50), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class Passage(Base):
    """One parsed sentence group, kept so an anchor always resolves.

    Re-parsing marks the old rows superseded instead of deleting them, so
    a summary written against an earlier parse still opens its sources.
    """

    __tablename__ = "passages"
    __table_args__ = (
        UniqueConstraint(
            "paper_id", "passage_id", name="uq_passages_paper_passage"
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    paper_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("saved_papers.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    passage_id: Mapped[str] = mapped_column(String(120), nullable=False)
    ordinal: Mapped[int] = mapped_column(Integer, nullable=False)
    section: Mapped[str | None] = mapped_column(Text, nullable=True)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    page: Mapped[int | None] = mapped_column(Integer, nullable=True)
    coords: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    text_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    paper_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    parser_version: Mapped[str] = mapped_column(String(50), nullable=False)
    superseded: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class Summary(Base):
    """A validated summary, kept so a cache loss removes nothing."""

    __tablename__ = "summaries"
    __table_args__ = (
        CheckConstraint(
            "level IN ('tldr', 'overview', 'structured')",
            name="ck_summaries_level",
        ),
        CheckConstraint(
            "mode IN ('full_text', 'abstract_only')",
            name="ck_summaries_mode",
        ),
        UniqueConstraint(
            "paper_id",
            "level",
            "paper_hash",
            "provider_model",
            "prompt_version",
            "parser_version",
            name="uq_summaries_identity",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    paper_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("saved_papers.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    level: Mapped[str] = mapped_column(String(20), nullable=False)
    mode: Mapped[str] = mapped_column(String(20), nullable=False)

    summary_text: Mapped[str] = mapped_column(Text, nullable=False)
    problem: Mapped[str | None] = mapped_column(Text, nullable=True)
    methodology: Mapped[str | None] = mapped_column(Text, nullable=True)
    results: Mapped[str | None] = mapped_column(Text, nullable=True)
    limitations: Mapped[str | None] = mapped_column(Text, nullable=True)
    incomplete_fields: Mapped[list] = mapped_column(
        JSONB, nullable=False, default=list
    )
    source_anchors: Mapped[list] = mapped_column(
        JSONB, nullable=False, default=list
    )

    provider: Mapped[str] = mapped_column(String(30), nullable=False)
    model: Mapped[str] = mapped_column(String(120), nullable=False)
    # provider and model together, as used in the cache key.
    provider_model: Mapped[str] = mapped_column(String(160), nullable=False)
    prompt_version: Mapped[str] = mapped_column(String(30), nullable=False)
    parser_version: Mapped[str] = mapped_column(String(50), nullable=False)
    paper_hash: Mapped[str] = mapped_column(String(64), nullable=False)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class Job(Base):
    """One unit of background work for one paper."""

    __tablename__ = "jobs"
    __table_args__ = (
        CheckConstraint(
            "kind IN ('parse', 'summarize')", name="ck_jobs_kind"
        ),
        CheckConstraint(
            "state IN ('queued', 'running', 'completed', 'failed', "
            "'cancelled')",
            name="ck_jobs_state",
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
    project_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("projects.id", ondelete="CASCADE"),
        nullable=False,
    )
    paper_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("saved_papers.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )

    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    level: Mapped[str | None] = mapped_column(String(20), nullable=True)
    state: Mapped[str] = mapped_column(
        String(20), nullable=False, default="queued", server_default="queued"
    )
    error_code: Mapped[str | None] = mapped_column(String(50), nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    retryable: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    attempts: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    started_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    finished_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
