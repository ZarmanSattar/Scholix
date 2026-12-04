import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, String, func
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
