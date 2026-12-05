import json
import os
import tempfile
import uuid
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.me import get_me
from app.core.auth import get_current_clerk_user_id
from app.core.config import PROJECT_ROOT
from app.db.models import FilterPreset, Project, SavedPaper, User
from app.db.session import get_db

router = APIRouter(prefix="/api/v1/me/exports", tags=["privacy"])

# Both are read at call time, never captured in defaults, so a test or a
# deployment can rebind them.
EXPORT_ROOT = PROJECT_ROOT / "backend" / "var"
EXPORT_TTL_SECONDS = 900

SCHEMA_VERSION = 1
DOWNLOAD_FILENAME = "scholix-export.zip"

# One message for a missing file, another user's export and an unknown id, so
# a caller cannot probe for export ids that are not theirs.
NOT_FOUND = "Export not found"
GONE = "This export has expired"


class ExportResponse(BaseModel):
    """A freshly created export and the moment it stops being downloadable."""

    id: uuid.UUID
    expires_at: datetime


def export_path(user_id: uuid.UUID, export_id: uuid.UUID) -> Path:
    """Where one user's export archive lives on disk."""
    return EXPORT_ROOT / "users" / str(user_id) / "exports" / f"{export_id}.zip"


def _expiry(path: Path) -> datetime:
    """When the archive at `path` expires, from its modification time."""
    modified = datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc)
    return modified + timedelta(seconds=EXPORT_TTL_SECONDS)


def _purge_expired() -> None:
    """Delete every user's expired archives.

    Best effort: a file that vanishes or cannot be removed is skipped rather
    than failing the request.
    """
    users = EXPORT_ROOT / "users"
    if not users.is_dir():
        return

    cutoff = datetime.now(tz=timezone.utc)
    for archive in users.glob("*/exports/*.zip"):
        try:
            if _expiry(archive) <= cutoff:
                archive.unlink()
        except OSError:
            continue


def _payload(
    user: User,
    projects: list[Project],
    presets: list[FilterPreset],
    papers: list[SavedPaper],
) -> dict:
    """The exported document.

    Deliberately carries no user id, no Clerk id and no credentials: it
    describes the account's own content only.
    """
    return {
        "schema_version": SCHEMA_VERSION,
        "exported_at": datetime.now(tz=timezone.utc).isoformat(),
        "profile": {
            "academic_role": user.academic_role,
            "institution": user.institution,
            "research_interests": list(user.research_interests),
            "citation_style": user.citation_style,
            "enabled_sources": list(user.enabled_sources),
            "created_at": user.created_at.isoformat() if user.created_at else None,
        },
        "projects": [
            {
                "id": str(project.id),
                "name": project.name,
                "created_at": (
                    project.created_at.isoformat() if project.created_at else None
                ),
            }
            for project in projects
        ],
        "filter_presets": [
            {
                "id": str(preset.id),
                "name": preset.name,
                "filters": preset.filters,
                "created_at": (
                    preset.created_at.isoformat() if preset.created_at else None
                ),
            }
            for preset in presets
        ],
        "papers": [
            {
                "project_id": str(paper.project_id),
                "title": paper.title,
                "authors": list(paper.authors or []),
                "year": paper.year,
                "venue": paper.venue,
                "type": paper.type,
                "language": paper.language,
                "fields": list(paper.fields or []),
                "abstract": paper.abstract,
                "doi": paper.doi,
                "arxiv_id": paper.arxiv_id,
                "citation_count": paper.citation_count,
                "citation_source": paper.citation_source,
                "open_access": paper.open_access,
                "pdf_url": paper.pdf_url,
                "url": paper.url,
                "kinds": list(paper.kinds or []),
                "field_tags": list(paper.field_tags or []),
                "sources": list(paper.sources or []),
                "status": paper.status,
                "saved_at": (
                    paper.created_at.isoformat() if paper.created_at else None
                ),
            }
            for paper in papers
        ],
        "analyses": [],
        "reports": [],
    }


def _write_archive(path: Path, payload: dict) -> None:
    """Write the archive to a temporary file, then rename it into place.

    A reader therefore never sees a half-written archive at `path`.
    """
    path.parent.mkdir(parents=True, exist_ok=True)

    document = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")

    handle, temporary = tempfile.mkstemp(dir=path.parent, suffix=".zip.part")
    os.close(handle)
    temporary_path = Path(temporary)
    try:
        with zipfile.ZipFile(
            temporary_path, "w", compression=zipfile.ZIP_DEFLATED
        ) as archive:
            archive.writestr("data.json", document)
        os.replace(temporary_path, path)
    except BaseException:
        temporary_path.unlink(missing_ok=True)
        raise


@router.post("", response_model=ExportResponse, status_code=status.HTTP_201_CREATED)
def create_export(
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> ExportResponse:
    """Build a downloadable archive of the caller's own data."""
    user = get_me(clerk_user_id=clerk_user_id, db=db)

    # Housekeeping first, so stale archives do not linger for other users.
    _purge_expired()

    projects = list(
        db.execute(
            select(Project)
            .where(Project.user_id == user.id)
            .order_by(Project.created_at.desc(), Project.id.desc())
        )
        .scalars()
        .all()
    )

    presets = list(
        db.execute(
            select(FilterPreset)
            .where(FilterPreset.user_id == user.id)
            .order_by(func.lower(FilterPreset.name), FilterPreset.id)
        )
        .scalars()
        .all()
    )

    # Only this user's saved papers, reached through their own projects.
    papers = list(
        db.execute(
            select(SavedPaper)
            .join(Project, SavedPaper.project_id == Project.id)
            .where(Project.user_id == user.id)
            .order_by(SavedPaper.created_at.desc(), SavedPaper.id.desc())
        )
        .scalars()
        .all()
    )

    export_id = uuid.uuid4()
    path = export_path(user.id, export_id)
    _write_archive(path, _payload(user, projects, presets, papers))

    return ExportResponse(id=export_id, expires_at=_expiry(path))


@router.get("/{export_id}/download")
def download_export(
    export_id: uuid.UUID,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> FileResponse:
    """Return the caller's archive, if it exists and has not expired.

    The path is built from the caller's own user id, so another user's
    archive is reported exactly like one that does not exist.
    """
    user = get_me(clerk_user_id=clerk_user_id, db=db)

    path = export_path(user.id, export_id)
    if not path.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=NOT_FOUND
        )

    if _expiry(path) <= datetime.now(tz=timezone.utc):
        path.unlink(missing_ok=True)
        raise HTTPException(status_code=status.HTTP_410_GONE, detail=GONE)

    return FileResponse(
        path,
        media_type="application/zip",
        filename=DOWNLOAD_FILENAME,
        headers={"Cache-Control": "no-store"},
    )
