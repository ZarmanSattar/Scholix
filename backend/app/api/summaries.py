"""Reading and asking for the summaries of one saved paper.

Every read and write goes through the caller's own project, and a paper
that belongs to someone else is reported exactly like one that does not
exist. Nothing is generated in a request: a summary that is not already
stored or cached is queued for the background worker, so a slow model
never holds a request open.
"""
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session

from app.api.me import get_me
from app.api.saved_papers import _own_paper, _own_project
from app.core.auth import get_current_clerk_user_id
from app.db.session import get_db
from app.papers import jobs as queue
from app.summarize import cache, prompts, provider, summarizer

router = APIRouter(prefix="/api/v1/projects", tags=["summaries"])

JOB_ACTIVE = (
    "This paper is already being worked on. Wait for it to finish, or "
    "cancel it first."
)


class SummaryOut(BaseModel):
    """One summary, in the shape it is stored and cached in."""

    model_config = ConfigDict(extra="ignore")

    paper_id: uuid.UUID
    mode: str
    level: str
    summary_text: str
    problem: str | None = None
    methodology: str | None = None
    results: str | None = None
    limitations: str | None = None
    incomplete_fields: list = []
    source_anchors: list = []
    provider: str
    model: str
    prompt_version: str
    parser_version: str
    # Whether this one is kept in the database, rather than only cached.
    stored: bool = False


class SummaryRequest(BaseModel):
    """Which summary is wanted, and whether to write it again."""

    model_config = ConfigDict(extra="forbid")

    level: Literal["tldr", "overview", "structured"]
    force: bool = False


class SummaryAnswer(BaseModel):
    """Either the summary itself, or the work queued to write it."""

    level: str
    mode: str
    cached: bool
    summary: SummaryOut | None = None
    job_id: uuid.UUID | None = None
    job_state: str | None = None


def _as_out(payload: dict, stored: bool) -> SummaryOut:
    entry = SummaryOut.model_validate(payload)
    entry.stored = stored
    return entry


@router.get(
    "/{project_id}/papers/{paper_id}/summaries",
    response_model=list[SummaryOut],
)
def list_summaries(
    project_id: uuid.UUID,
    paper_id: uuid.UUID,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> list[SummaryOut]:
    """The newest valid summary this paper has at each level."""
    user = get_me(clerk_user_id=clerk_user_id, db=db)
    project = _own_project(db, user.id, project_id)
    paper = _own_paper(db, project.id, paper_id)

    newest = cache.latest(db, paper.id)
    out: list[SummaryOut] = []
    for level in prompts.LEVELS:
        row = newest.get(level)
        if row is not None:
            out.append(_as_out(cache.payload_of(row), stored=True))
    return out


@router.post(
    "/{project_id}/papers/{paper_id}/summaries",
    response_model=SummaryAnswer,
    status_code=status.HTTP_202_ACCEPTED,
)
def request_summary(
    project_id: uuid.UUID,
    paper_id: uuid.UUID,
    payload: SummaryRequest,
    response: Response,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> SummaryAnswer:
    """Give back the summary if it exists, or queue the work to write it."""
    user = get_me(clerk_user_id=clerk_user_id, db=db)
    project = _own_project(db, user.id, project_id)
    paper = _own_paper(db, project.id, paper_id)

    mode = summarizer.mode_for(db, paper)
    if mode is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=summarizer.MESSAGES[summarizer.NOT_READY],
        )
    if mode == summarizer.ABSTRACT_ONLY and payload.level != "tldr":
        # An abstract supports a labelled TLDR and nothing more.
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=summarizer.ABSTRACT_TLDR_ONLY,
        )

    if not payload.force:
        marks = summarizer.identity(db, paper, mode)
        found, _ = cache.lookup(
            db,
            user.id,
            project.id,
            paper.id,
            payload.level,
            marks.paper_hash,
            provider.provider_model(),
            prompts.PROMPT_VERSION,
            marks.parser_version,
        )
        if found is not None:
            response.status_code = status.HTTP_200_OK
            return SummaryAnswer(
                level=payload.level,
                mode=mode,
                cached=True,
                summary=_as_out(found, stored=True),
            )

    busy = queue.active_job(db, paper.id)
    if busy is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=JOB_ACTIVE
        )

    job = queue.enqueue(
        db,
        user.id,
        project.id,
        paper.id,
        queue.SUMMARIZE,
        level=payload.level,
    )

    return SummaryAnswer(
        level=payload.level,
        mode=mode,
        cached=False,
        job_id=job.id,
        job_state=job.state,
    )
