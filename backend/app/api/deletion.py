import shutil
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.ai import vectors
from app.api import exports
from app.core.auth import get_current_clerk_user_id
from app.core.config import settings
from app.db.models import DeletionRequest, User
from app.db.session import get_db
from app.papers import storage, summary_keys
from app.search import service as search_service

router = APIRouter(prefix="/api/v1/me", tags=["privacy"])

CLERK_USERS_URL = "https://api.clerk.com/v1/users"
CLERK_TIMEOUT_SECONDS = 10

# How long a finished request is kept before it stops blocking a fresh
# sign-up with the same Clerk id.
COMPLETED_RETENTION = timedelta(hours=1)

STEP_ORDER = ("files", "records", "identity")

StepState = Literal["pending", "done", "failed"]


class DeleteConfirmation(BaseModel):
    """Explicit confirmation that the account should be destroyed."""

    model_config = ConfigDict(extra="forbid")

    confirm: Literal["DELETE"]


class DeletionSteps(BaseModel):
    files: StepState
    records: StepState
    identity: StepState


class DeletionStatus(BaseModel):
    state: Literal["pending", "failed", "complete"]
    steps: DeletionSteps


def purge_files(user_id) -> None:
    """Remove every stored file belonging to one user.

    Both roots are read at call time, so a rebound root is honoured: the
    export folder and the uploaded PDFs.
    """
    folder = exports.EXPORT_ROOT / "users" / str(user_id)
    if folder.exists():
        shutil.rmtree(folder)

    # Their uploaded papers go too.
    storage.delete_user_folder(user_id)


def purge_records(db: Session, clerk_user_id: str) -> None:
    """Delete only this user's stored records.

    Their vectors go first, while their user id is still known. A vector
    store that cannot be reached fails this step so it can be retried,
    rather than leaving vectors behind with no row to find them by.
    """
    owner = db.execute(
        select(User.id).where(User.clerk_user_id == clerk_user_id)
    ).scalar_one_or_none()

    if owner is not None:
        # A collection that was never created means there is nothing of
        # theirs to remove, which counts as done.
        vectors.delete_user(str(owner))
        # Their cached summaries go while their id is still known. A cache
        # that cannot be reached fails this step for retry, rather than
        # leaving summaries behind with no row to find them by.
        summary_keys.delete_user_keys(str(owner))

    db.execute(delete(User).where(User.clerk_user_id == clerk_user_id))
    db.commit()
    # Their cached search replies go too, so nothing of theirs is left in
    # memory either.
    search_service.clear_user(clerk_user_id)


def delete_clerk_user(clerk_user_id: str) -> None:
    """Delete the sign-in account at Clerk.

    A 404 counts as success: the identity is already gone. Any other error
    propagates. The secret key is never logged or echoed.
    """
    secret = settings.clerk_secret_key.get_secret_value()
    if not secret:
        # Fail before building a request, so nothing is sent unauthenticated.
        raise RuntimeError("Clerk secret key is not configured")

    url = f"{CLERK_USERS_URL}/{urllib.parse.quote(clerk_user_id, safe='')}"
    request = urllib.request.Request(
        url,
        method="DELETE",
        headers={
            "Authorization": f"Bearer {secret}",
            "User-Agent": "scholix-api",
        },
    )

    try:
        with urllib.request.urlopen(request, timeout=CLERK_TIMEOUT_SECONDS):
            return
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return
        raise


def _blank_steps() -> dict:
    return {name: "pending" for name in STEP_ORDER}


def _purge_old_requests(db: Session) -> None:
    """Drop requests that finished long enough ago to stop mattering."""
    cutoff = datetime.now(tz=timezone.utc) - COMPLETED_RETENTION
    db.execute(
        delete(DeletionRequest).where(
            DeletionRequest.completed_at.is_not(None),
            DeletionRequest.completed_at < cutoff,
        )
    )
    db.commit()


def _state(steps: dict) -> str:
    if all(steps.get(name) == "done" for name in STEP_ORDER):
        return "complete"
    if any(steps.get(name) == "failed" for name in STEP_ORDER):
        return "failed"
    return "pending"


def _as_status(steps: dict) -> DeletionStatus:
    return DeletionStatus(state=_state(steps), steps=DeletionSteps(**steps))


def _save(db: Session, clerk_user_id: str, steps: dict) -> None:
    db.execute(
        update(DeletionRequest)
        .where(DeletionRequest.clerk_user_id == clerk_user_id)
        .values(steps=steps)
    )
    db.commit()


@router.delete("", response_model=DeletionStatus)
def delete_account(
    payload: DeleteConfirmation,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> DeletionStatus:
    """Permanently delete the caller's account, resuming where it left off."""
    _purge_old_requests(db)

    # Record the intent before touching anything, so a crash mid-way still
    # leaves the account marked for deletion. Concurrent calls are safe:
    # whoever loses the race simply reads the existing row.
    db.execute(
        insert(DeletionRequest)
        .values(clerk_user_id=clerk_user_id, steps=_blank_steps())
        .on_conflict_do_nothing(index_elements=["clerk_user_id"])
    )
    db.commit()

    request = db.execute(
        select(DeletionRequest).where(
            DeletionRequest.clerk_user_id == clerk_user_id
        )
    ).scalar_one()
    steps = dict(request.steps)

    for name in STEP_ORDER:
        if steps.get(name) == "done":
            continue

        try:
            if name == "files":
                # The row may already be gone from an earlier attempt; there
                # is nothing to purge in that case.
                user_id = db.execute(
                    select(User.id).where(User.clerk_user_id == clerk_user_id)
                ).scalar_one_or_none()
                if user_id is not None:
                    purge_files(user_id)
            elif name == "records":
                purge_records(db, clerk_user_id)
            else:
                delete_clerk_user(clerk_user_id)
        except Exception:
            db.rollback()
            steps[name] = "failed"
            _save(db, clerk_user_id, steps)
            return _as_status(steps)

        steps[name] = "done"
        _save(db, clerk_user_id, steps)

    db.execute(
        update(DeletionRequest)
        .where(DeletionRequest.clerk_user_id == clerk_user_id)
        .values(completed_at=datetime.now(tz=timezone.utc))
    )
    db.commit()

    return _as_status(steps)


@router.get("/deletion", response_model=DeletionStatus)
def deletion_status(
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> DeletionStatus:
    """Report the caller's deletion progress."""
    _purge_old_requests(db)

    request = db.execute(
        select(DeletionRequest).where(
            DeletionRequest.clerk_user_id == clerk_user_id
        )
    ).scalar_one_or_none()

    if request is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No deletion request found",
        )

    return _as_status(dict(request.steps))
