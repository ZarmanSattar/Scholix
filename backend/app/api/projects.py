import unicodedata
import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, ConfigDict, StringConstraints, field_validator
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.api.me import get_me
from app.core.auth import get_current_clerk_user_id
from app.db.models import Job, Project
from app.db.session import get_db
from app.papers import jobs as queue
from app.papers import storage, summary_keys

router = APIRouter(prefix="/api/v1/projects", tags=["projects"])

MAX_NAME = 200

# One message for both "does not exist" and "belongs to someone else", so a
# caller cannot probe for other users' project ids.
NOT_FOUND = "Project not found"

BUSY = (
    "A paper in this project is still being read or summarised. Wait for it "
    "to finish, or cancel it first."
)


class ProjectCreate(BaseModel):
    """A new project for the signed-in user."""

    model_config = ConfigDict(extra="forbid")

    name: Annotated[
        str, StringConstraints(min_length=1, max_length=MAX_NAME)
    ]

    @field_validator("name", mode="before")
    @classmethod
    def _trim(cls, value: object) -> object:
        """Trim first, so the length limits apply to the stored name."""
        if not isinstance(value, str):
            return value
        return value.strip()

    @field_validator("name")
    @classmethod
    def _no_control_characters(cls, value: str) -> str:
        if any(unicodedata.category(char) == "Cc" for char in value):
            raise ValueError("name must not contain control characters")
        return value


class ProjectUpdate(ProjectCreate):
    """A new name for a project, under the same rules as the first one."""


class ProjectResponse(BaseModel):
    """A project, as returned to its owner."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    created_at: datetime


@router.get("", response_model=list[ProjectResponse])
def list_projects(
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> list[Project]:
    """Return the caller's own projects, newest first."""
    user = get_me(clerk_user_id=clerk_user_id, db=db)

    return list(
        db.execute(
            select(Project)
            .where(Project.user_id == user.id)
            # id breaks ties so rows created in the same instant keep a
            # stable order between requests.
            .order_by(Project.created_at.desc(), Project.id.desc())
        )
        .scalars()
        .all()
    )


@router.post("", response_model=ProjectResponse, status_code=status.HTTP_201_CREATED)
def create_project(
    payload: ProjectCreate,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> Project:
    """Create a project owned by the caller."""
    user = get_me(clerk_user_id=clerk_user_id, db=db)

    project = Project(user_id=user.id, name=payload.name)
    db.add(project)
    db.commit()
    db.refresh(project)
    return project


@router.get("/{project_id}", response_model=ProjectResponse)
def get_project(
    project_id: uuid.UUID,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> Project:
    """Return one of the caller's projects.

    Filtering on the owner as well as the id means another user's project is
    reported exactly like a project that does not exist.
    """
    user = get_me(clerk_user_id=clerk_user_id, db=db)

    project = db.execute(
        select(Project).where(
            Project.id == project_id,
            Project.user_id == user.id,
        )
    ).scalar_one_or_none()

    if project is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=NOT_FOUND
        )

    return project


@router.patch("/{project_id}", response_model=ProjectResponse)
def rename_project(
    project_id: uuid.UUID,
    payload: ProjectUpdate,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> Project:
    """Rename one of the caller's projects."""
    project = get_project(
        project_id=project_id, clerk_user_id=clerk_user_id, db=db
    )

    project.name = payload.name
    db.commit()
    db.refresh(project)
    return project


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_project(
    project_id: uuid.UUID,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> Response:
    """Delete one of the caller's projects and everything in it.

    The database rows cascade. The files and the cached summaries go after
    the commit, and neither can fail the request: by then the project is
    gone.
    """
    # Kept as a plain value, because the commit below expires the row.
    user_id = get_me(clerk_user_id=clerk_user_id, db=db).id

    # Locked, so no new job can join the project between the check for
    # unfinished work and the delete.
    owned = db.execute(
        select(Project.id)
        .where(Project.id == project_id, Project.user_id == user_id)
        .with_for_update()
    ).scalar_one_or_none()
    if owned is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=NOT_FOUND
        )

    unfinished = db.execute(
        select(Job.id)
        .where(
            Job.project_id == project_id,
            Job.state.in_((queue.QUEUED, queue.RUNNING)),
        )
        .limit(1)
    ).scalar_one_or_none()
    if unfinished is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=BUSY)

    db.execute(
        delete(Project).where(
            Project.id == project_id, Project.user_id == user_id
        )
    )
    db.commit()

    try:
        storage.delete_project_folder(user_id, project_id)
    except OSError:
        # Deleting the account later removes the whole user folder.
        pass

    try:
        summary_keys.delete_project_keys(user_id, project_id)
    except Exception:
        # These keys can no longer be read, and they expire on their own.
        pass

    return Response(status_code=status.HTTP_204_NO_CONTENT)
