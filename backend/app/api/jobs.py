"""Looking at, stopping and retrying background work.

A job is only ever reachable by the person who created it; anything else
is reported exactly like a job that does not exist.
"""
import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.api.me import get_me
from app.core.auth import get_current_clerk_user_id
from app.db.models import Job, SavedPaper
from app.db.session import get_db
from app.papers import jobs as queue

router = APIRouter(prefix="/api/v1/jobs", tags=["jobs"])

JOB_NOT_FOUND = "Job not found"
NOT_RUNNING = "That job has already finished."
NOT_RETRYABLE = "That job cannot be tried again."


class JobOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    project_id: uuid.UUID
    paper_id: uuid.UUID
    kind: str
    level: str | None
    state: str
    error_code: str | None
    error_message: str | None
    retryable: bool
    attempts: int
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None


def own_job(db: Session, user_id: uuid.UUID, job_id: uuid.UUID) -> Job:
    """The caller's job, or a 404 that reveals nothing."""
    job = db.execute(
        select(Job).where(Job.id == job_id, Job.user_id == user_id)
    ).scalar_one_or_none()
    if job is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=JOB_NOT_FOUND
        )
    return job


@router.get("/{job_id}", response_model=JobOut)
def read_job(
    job_id: uuid.UUID,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> Job:
    """How one piece of background work is getting on."""
    user = get_me(clerk_user_id=clerk_user_id, db=db)
    return own_job(db, user.id, job_id)


@router.post("/{job_id}/cancel", response_model=JobOut)
def cancel_job(
    job_id: uuid.UUID,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> Job:
    """Stop a job. A running one stops at its next safe point."""
    user = get_me(clerk_user_id=clerk_user_id, db=db)
    job = own_job(db, user.id, job_id)

    if job.state not in (queue.QUEUED, queue.RUNNING):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=NOT_RUNNING
        )

    db.execute(
        update(Job)
        .where(Job.id == job.id, Job.state.in_((queue.QUEUED, queue.RUNNING)))
        .values(state=queue.CANCELLED, finished_at=queue.now())
    )
    db.commit()
    db.refresh(job)
    return job


@router.post("/{job_id}/retry", response_model=JobOut)
def retry_job(
    job_id: uuid.UUID,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> Job:
    """Queue a finished job again, reusing the same row.

    Reusing the row is what keeps a retry from producing a second set of
    results for the same paper.
    """
    user = get_me(clerk_user_id=clerk_user_id, db=db)
    job = own_job(db, user.id, job_id)

    if job.state in (queue.QUEUED, queue.RUNNING):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="That job is already waiting to run.",
        )
    if job.state == queue.COMPLETED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=NOT_RETRYABLE
        )

    db.execute(
        update(Job)
        .where(Job.id == job.id)
        .values(
            state=queue.QUEUED,
            error_code=None,
            error_message=None,
            retryable=False,
            started_at=None,
            finished_at=None,
        )
    )
    if job.kind == queue.PARSE:
        # Waiting to be read again.
        db.execute(
            update(SavedPaper)
            .where(SavedPaper.id == job.paper_id)
            .values(status="pending")
        )
    db.commit()
    db.refresh(job)
    return job
